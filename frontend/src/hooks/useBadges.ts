import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useReadContracts, useWriteContract } from "wagmi";
import { encodeFunctionData, getAddress, isAddress, toHex, type Address, type Hex } from "viem";
import { BADGES_ABI } from "../lib/abiBadges";
import { GAME2048_ABI } from "../lib/abi";
import { BADGES_ADDRESS, GAME2048_ADDRESS, TARGET_CHAIN } from "../lib/constants";
import { BADGE_RACES } from "../config/badges";
import { claimableProof, parseRaceProofFile, raceBadgeId, type RaceProofFile } from "../lib/badgeProof";
import { badgeTiles, claimErrorMessage, claimKey, type BadgeReads, type ClaimTarget } from "../lib/badges";
import { isInsufficientGasError } from "../lib/gasError";
import { classifyTxError } from "../lib/txErrors";
import { useNoGas } from "../contexts/NoGasContext";
import { useAuth } from "../auth/AuthContext";
import { useContractAddress, useContractPublicClient } from "./useContractData";
import { useSigner } from "./useSigner";

/**
 * The profile's Badges section (docs/design/ACHIEVEMENT_BADGES.md). `enabled` is false while
 * BADGES_ADDRESS is null, and then nothing is read or sent. Claims are offered only on the player's own
 * profile with that same wallet connected, and are sent the way the Shop sends: wagmi for browser
 * wallets, eth_sendTransaction through Magic for email sign-ins.
 */
export function useBadges(profileAddress: string | null, isOwnProfile: boolean) {
  const player = profileAddress && isAddress(profileAddress, { strict: false }) ? getAddress(profileAddress) : null;
  const enabled = !!BADGES_ADDRESS && !!player;
  const connected = useContractAddress();
  const canClaim = enabled && isOwnProfile && !!connected && getAddress(connected) === player;

  const raceIds = BADGE_RACES.map((r) => r.raceId);
  const ids = [1n, 2n, 3n, ...raceIds.map((r) => BigInt(raceBadgeId(r)))];
  const badges = BADGES_ADDRESS ?? "0x0000000000000000000000000000000000000000";
  const who = player ?? "0x0000000000000000000000000000000000000000";
  const reads = useReadContracts({
    contracts: [
      { address: badges, abi: BADGES_ABI, functionName: "balanceOfBatch", args: [ids.map(() => who), ids] },
      { address: badges, abi: BADGES_ABI, functionName: "isEligible", args: [who, 1n] },
      { address: badges, abi: BADGES_ABI, functionName: "isEligible", args: [who, 2n] },
      { address: badges, abi: BADGES_ABI, functionName: "isEligible", args: [who, 3n] },
      { address: GAME2048_ADDRESS, abi: GAME2048_ABI, functionName: "bestTile", args: [who] },
      { address: GAME2048_ADDRESS, abi: GAME2048_ABI, functionName: "streakCount", args: [who] },
    ] as const,
    query: { enabled, staleTime: 30_000 },
  });
  const roots = useReadContracts({
    contracts: raceIds.map((raceId) => ({ address: badges, abi: BADGES_ABI, functionName: "raceRoot" as const, args: [raceId] as const })),
    query: { enabled: enabled && raceIds.length > 0, staleTime: 30_000 },
  });

  // Race lists are only needed to claim, so only the player's own profile fetches them.
  const files = useQuery({
    queryKey: ["badge-race-files", raceIds.join(",")],
    enabled: canClaim && raceIds.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Record<number, RaceProofFile | null>> => {
      const out: Record<number, RaceProofFile | null> = {};
      await Promise.all(raceIds.map(async (raceId) => {
        try {
          const res = await fetch(`/badges/races/${raceId}.json`, { cache: "no-cache" });
          out[raceId] = res.ok ? parseRaceProofFile(await res.json(), raceId) : null;
        } catch {
          out[raceId] = null;
        }
      }));
      return out;
    },
  });

  const state: BadgeReads | "loading" | "error" = useMemo(() => {
    if (!enabled || reads.isLoading || (raceIds.length > 0 && roots.isLoading)) return "loading";
    const r = reads.data;
    if (!r || r.some((x) => x.status !== "success")) return "error";
    const [balances, e1, e2, e3, tile, streak] = r.map((x) => x.result) as [readonly bigint[], boolean, boolean, boolean, number, bigint];
    // A race root that can't be read just means no claim is offered for that race.
    const rootOf = (i: number) => (roots.data?.[i]?.status === "success" ? (roots.data[i].result as Hex) : null);
    return {
      held: { 1: balances[0] > 0n, 2: balances[1] > 0n, 3: balances[2] > 0n },
      eligible: { 1: e1, 2: e2, 3: e3 },
      bestTile: Number(tile),
      streak: Number(streak),
      races: BADGE_RACES.map((race, i) => {
        const file = files.data?.[race.raceId] ?? null;
        return {
          raceId: race.raceId,
          title: race.title,
          held: balances[3 + i] > 0n,
          proof: file && player ? claimableProof(file, player, rootOf(i)) : null,
        };
      }),
    };
  }, [enabled, reads.isLoading, reads.data, roots.isLoading, roots.data, raceIds.length, files.data, player]);

  // ── Claiming ──────────────────────────────────────────────────────────────
  const { writeContractAsync } = useWriteContract();
  const { authType } = useAuth();
  const { signer } = useSigner();
  const publicClient = useContractPublicClient();
  const { triggerNoGas } = useNoGas();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [claimed, setClaimed] = useState<string | null>(null);

  const send = useCallback(async (target: ClaimTarget): Promise<Hex> => {
    if (!BADGES_ADDRESS || !connected) throw new Error("No wallet connected");
    const call = target.type === "badge"
      ? { functionName: "claim" as const, args: [BigInt(target.badgeId)] as const }
      : { functionName: "claimRace" as const, args: [target.raceId, target.proof] as const };
    if (authType !== "magic") {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return writeContractAsync({ address: BADGES_ADDRESS, abi: BADGES_ABI, chainId: TARGET_CHAIN.id, ...call } as any);
    }
    if (!signer) throw new Error("Your wallet is still connecting. Please wait a moment and try again.");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = encodeFunctionData({ abi: BADGES_ABI, ...call } as any);
    // Estimating first surfaces a revert (e.g. not eligible) before the wallet is asked.
    const [gas, gasPrice] = await Promise.all([
      publicClient.estimateGas({ account: connected as Address, to: BADGES_ADDRESS, data }),
      publicClient.getGasPrice(),
    ]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (await (signer as any).request({
      method: "eth_sendTransaction",
      params: [{ from: connected, to: BADGES_ADDRESS, data, gas: toHex((gas * 12n) / 10n), gasPrice: toHex((gasPrice * 12n) / 10n) }],
    })) as Hex;
  }, [authType, connected, signer, publicClient, writeContractAsync]);

  const claim = useCallback(async (target: ClaimTarget) => {
    if (!canClaim || pending) return;
    const key = claimKey(target);
    setPending(key);
    setError(null);
    setClaimed(null);
    try {
      const hash = await send(target);
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (receipt.status !== "success") throw new Error("reverted");
      setClaimed(key);
    } catch (e) {
      if (isInsufficientGasError(e)) {
        triggerNoGas();
        setError("You need a little CELO for gas: see the pop-up.");
      } else if (classifyTxError(e) === "receipt_timeout") {
        // Not mined yet isn't a failure: the claim may still land, so don't invite a second one.
        setError("Still confirming. Your badge will show here once it lands; there's no need to claim again.");
        setTimeout(() => reads.refetch(), 60_000);
      } else {
        setError(claimErrorMessage(e));
      }
    } finally {
      setPending(null);
      reads.refetch();
      roots.refetch();
    }
  }, [canClaim, pending, send, publicClient, triggerNoGas, reads, roots]);

  return { enabled, tiles: badgeTiles(state, canClaim), canClaim, claim, pending, error, claimed };
}
