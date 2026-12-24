import { useCallback, useEffect, useRef, useState } from "react";
import { BaseError, ContractFunctionRevertedError, encodeFunctionData, keccak256, toHex } from "viem";
import { useAccount } from "wagmi";
import { signTransaction } from "viem/actions";
import {
  usePublicClient,
  useReadContract,
  useSwitchChain,
  useWaitForTransactionReceipt,
} from "wagmi";
import { useWalletChainId } from "./useWalletChainId";
import { GAME2048_ABI } from "../lib/abi";
import { GAME2048_MERGED_ABI } from "../lib/abiMerged";
import { GAME2048_ADDRESS, TARGET_CHAIN } from "../lib/constants";
import { GameState, generateSeed } from "../lib/gameLogic";
import { challengeStartDecision } from "../lib/challenges";
import { isInsufficientGasError } from "../lib/gasError";
import { formatCelo, planTransaction, type TxPlan } from "../lib/gasPlan";
import { classifyTxError } from "../lib/txErrors";
import { RPC_REJECTED_MESSAGE, SUBMIT_FAILED_MESSAGE, isRpcRejection, playerMessageFor, redactDetail, rpcHostOf } from "../lib/txErrorMessage";
import { runExclusive } from "../lib/runExclusive";
import { useNoGas } from "../contexts/NoGasContext";
import { useToast } from "../contexts/ToastContext";
import { useAuth } from "../auth/AuthContext";
import { useContractAddress } from "./useContractData";
import { getUserStorage, setUserStorage, removeUserStorage } from "../lib/unifiedStorage";
import { storeSeedInIndexedDB, recoverSeedFromIndexedDB, clearSeedFromIndexedDB } from "../lib/seedStorage";
import { undoClaimBlocker } from "../lib/undoAvailability";
import { useSigner } from "./useSigner";
import { useGasFaucet } from "./useGasFaucet";
import {
  CONFIRM_CAP_MS,
  STILL_CONFIRMING_TITLE,
  clearPending,
  errorCodeFor,
  loadPending,
  SESSION_CHANNEL,
  UNSAVEABLE_COPY,
  type UnsaveableKey,
  recoveryClient,
  replacedByOtherTab,
  revertNameOf,
  savePending,
  settle,
  unsaveableIssue,
  unsaveableKeyForRevert,
  waitForReceiptCapped,
  savedRunOf,
  type PendingTx,
  type SavedRun,
  type SubmitIssue,
  type SubmitStageName,
} from "../lib/submitRecovery";
import { APP_VERSION, reportClientError, type ClientErrorReport } from "../lib/clientError";
import { logSubmit } from "../lib/submitLog";
import { gateReport } from "../lib/gateReport";

// Gas limits used only if live estimation fails. The balance a node requires
// is computed per transaction from these (or the estimate) × live fees — see
// lib/gasPlan.ts. There is no fixed "enough gas" threshold any more.
const START_SESSION_FALLBACK_GAS = 200_000n;
const SUBMIT_SCORE_FALLBACK_GAS = 500_000n;
const CONSUME_UNDO_FALLBACK_GAS = 80_000n;

// Durable, session-scoped copy of the committed seed. Kept separate from the
// game-state seed (blockslide_game_*) so a board reset, remount, or "play
// locally" can't orphan the on-chain session — submitScore can always recover
// the seed that matches the committed hash from here.
const SESSION_SEED_KEY = "session_seed";

export type SessionPhase =
  | "idle"        // no wallet / no active session
  | "starting"    // waiting for startSession tx
  | "active"      // session live, playing
  | "submitting"  // waiting for submitScore tx (sent but not mined)
  | "finalizing"  // submitScore sent, waiting for receipt (mined)
  | "done";       // score submitted and confirmed on-chain

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

// The seed backup is a fallback; a slow or unreachable API must never hold up
// starting a game or submitting a score.
const SEED_API_TIMEOUT_MS = 10_000;
/** A timeout signal where the browser has one (iOS Safari < 16 does not); otherwise none. */
const seedApiSignal = (): AbortSignal | undefined =>
  typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(SEED_API_TIMEOUT_MS)
    : undefined;

/**
 * An error whose message was written for the player. parseContractError shows
 * it as is, instead of matching words inside it (e.g. "on-chain" would read as
 * a network error).
 */
export class PlayerFacingError extends Error {}

const CHALLENGE_BUSY_MESSAGE =
  "You have a game in progress. Finish and submit it (or wait up to 2 hours for it to expire), then start the challenge.";

export function useGameSession() {
  const address = useContractAddress();
  const { isConnected, authType } = useAuth();
  const chainId = useWalletChainId();
  const { connector } = useAccount();
  const { switchChain, isPending: isSwitchPending } = useSwitchChain();
  const { triggerNoGas } = useNoGas();
  const { showToast } = useToast();

  // Public client uses our transport (ankr first) — for nonce reads and broadcast.
  const publicClient = usePublicClient({ chainId: TARGET_CHAIN.id });
  // Single source of truth for signer — all three features (game, username, identity)
  // call useSigner() so there's exactly one code path, one retry strategy, one error handler.
  const { signer, error: signerError } = useSigner();
  // Gas faucet for topping up CELO when balance is low
  const { topUpGasIfNeeded } = useGasFaucet();

  // Manual tx state — replaces useSendTransaction so we can use signTransaction
  // + sendRawTransaction and keep the same interface for the rest of the hook.
  const [txHash, setTxHash] = useState<`0x${string}` | undefined>();
  const [isPending, setIsPending] = useState(false);
  const resetWrite = useCallback(() => {
    setTxHash(undefined);
    setIsPending(false);
  }, []);

  const { isSuccess: txConfirmed, isError: txWaitError, data: txReceipt } =
    useWaitForTransactionReceipt({ hash: txHash });

  const [phase, setPhase] = useState<SessionPhase>("idle");
  const pendingActionRef = useRef<"start" | "submit" | null>(null);
  // The seed hash of the most recent startSession broadcast — lets the
  // reverted-receipt handler re-simulate and decode the *real* revert reason
  // instead of guessing.
  const lastStartSeedRef = useRef<`0x${string}` | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  // What the sheet shows for a failed or unconfirmed submit: an optional title (null = the friendly line)
  // and a short code for support. pending = the transaction may still land; the player checks again.
  const [issue, setIssue] = useState<SubmitIssue | null>(null);
  // The last submit failure's details, kept for "Report problem" (redacted, never shown to the player).
  const lastFailureRef = useRef<ClientErrorReport | null>(null);
  // This tab's own game start (wall clock + a per-tab id), so another tab's newer start can be recognised.
  const ownSessionRef = useRef<{ at: number; tab: string } | null>(null);
  const tabIdRef = useRef(Math.random().toString(36).slice(2));
  const channelRef = useRef<BroadcastChannel | null>(null);

  // A run that can't be saved: the plain reason on the sheet, and a gate report (no wallet address) so we can
  // see how often runs expire or get replaced.
  const failUnsaveable = useCallback((key: UnsaveableKey) => {
    setError(UNSAVEABLE_COPY[key]);
    setIssue(unsaveableIssue(key));
    reportClientError(gateReport({ key, walletType: authType === "magic" ? "magic" : "wallet", appVersion: APP_VERSION }));
  }, [authType]);

  // Another tab started a newer game for this wallet: this tab's game can't be saved any more.
  useEffect(() => {
    if (!address || typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(SESSION_CHANNEL);
    channelRef.current = ch;
    ch.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { address?: string; at?: number; tab?: string } | null;
      const own = ownSessionRef.current;
      if (!own || !msg || typeof msg.at !== "number" || typeof msg.tab !== "string") return;
      if (replacedByOtherTab(own, { address: msg.address ?? "", at: msg.at, tab: msg.tab }, address)) {
        ownSessionRef.current = null;
        failUnsaveable("OPEN_IN_OTHER_TAB");
      }
    };
    return () => {
      ch.close();
      if (channelRef.current === ch) channelRef.current = null;
    };
  }, [address]);
  // True when an active session can't be submitted because its seed is
  // unrecoverable on this device — the only escape is waiting for it to expire.
  const [sessionStuck, setSessionStuck] = useState(false);

  // For Magic users, the embedded wallet is hardcoded to Celo (42220) via Magic's config,
  // so we never need to check/switch chains. For Web3 wallet users, compare against the
  // wallet's real chain — see useWalletChainId for why useChainId() can't do this.
  const isWrongChain =
    authType === "magic" ? false : (!!address && chainId !== undefined && chainId !== TARGET_CHAIN.id);

  // Log auth state for debugging (especially Magic/email submit issues)
  useEffect(() => {
    if (phase === "submitting" || phase === "starting") {
      console.log(`[Game Session] Submitting with authType=${authType}, chainId=${chainId}, isWrongChain=${isWrongChain}`);
    }
  }, [phase, authType, chainId, isWrongChain]);

  const contractDeployed = GAME2048_ADDRESS !== ZERO_ADDRESS;

  const { data: onChainSession, refetch: refetchSession } = useReadContract({
    address: GAME2048_ADDRESS,
    abi: GAME2048_ABI,
    functionName: "getSession",
    args: address ? [address] : undefined,
    query: {
      enabled: !!address && contractDeployed && !isWrongChain,
      // While a start is in flight, poll the chain so the session is seen as live
      // even if the receipt watcher never reports back (Submit depends on it).
      refetchInterval: phase === "starting" ? 4_000 : false,
    },
  });

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const submissionInProgressRef = useRef(false);

  useEffect(() => {
    if (!address) {
      setPhase("idle");
      return;
    }
    // Don't reset phase to idle during submission, even if cache shows session inactive.
    // This prevents race conditions where background refetches return stale cache data
    // that shows the session as inactive, resetting phase and hiding the Submit button.
    if (submissionInProgressRef.current) {
      return;
    }
    if (onChainSession?.active) {
      // "starting" included: if the chain already shows the session live, the
      // start went through, whether or not the receipt watcher has fired.
      // "done" is not included: a confirmed save stays confirmed, even if a lagging read still shows a session.
      if (phaseRef.current === "idle" || phaseRef.current === "starting") {
        if (phaseRef.current === "starting") pendingActionRef.current = null;
        setPhase("active");
      }
    } else if (phaseRef.current === "active") {
      setPhase("idle");
    }
  }, [address, onChainSession?.active]);

  // Clear the stuck flag once the on-chain session is no longer active
  // (submitted, expired-and-cleared, or replaced by a new session).
  useEffect(() => {
    if (!onChainSession?.active) setSessionStuck(false);
  }, [onChainSession?.active]);

  // Only watches "start" here — submitScore owns its own completion (including
  // the reverted-receipt check) via its own imperative wait below, so a single
  // path decides the outcome instead of two watchers racing on the same hash.
  useEffect(() => {
    if (pendingActionRef.current !== "start") return;
    if (!txConfirmed && !txWaitError) return;

    const reverted = txReceipt?.status === "reverted" || txWaitError;
    pendingActionRef.current = null;
    setIsPending(false);

    if (reverted) {
      setPhase("idle");
      // Decode the actual revert instead of guessing. startSession on the
      // deployed contract can only revert with SessionAlreadyActive (there is
      // no verification or gas gate on it), so re-simulate to get the precise
      // reason. This branch is now a rare safety net — startSession simulates
      // before broadcasting — but when it fires the message must still be true.
      const seedForDecode = lastStartSeedRef.current;
      if (publicClient && address && seedForDecode) {
        publicClient
          .simulateContract({
            account: address,
            address: GAME2048_ADDRESS,
            abi: GAME2048_ABI,
            functionName: "startSession",
            args: [keccak256(seedForDecode)],
          })
          .then(() => {
            // Simulation passes now — the on-chain revert was transient (e.g. a
            // prior session cleared between broadcast and mining).
            setError("Starting the game didn't go through. Tap New Game to try again.");
          })
          .catch((e) => {
            setError(parseContractError(e as Error));
          });
      } else {
        setError(
          "Starting the game didn't go through on-chain. If you have a game in progress, submit it to finish it; otherwise tap New Game to try again.",
        );
      }
    } else {
      setPhase("active");
    }
    refetchSession();
  }, [txConfirmed, txWaitError, txReceipt, refetchSession, publicClient, address]);

  // ── Core transaction helper ───────────────────────────────────────────────
  // Takes the wallet client as a parameter (rather than closing over the
  // reactive hook value) so callers can resolve it — including the
  // imperative fallback below — right before signing, guaranteeing this
  // function always uses the freshest signer instead of a possibly-stale one.
  const signAndBroadcast = useCallback(async (
    activeSigner: any,
    data: `0x${string}`,
    plan: TxPlan,
    waitForReceipt: boolean = false,
  ): Promise<`0x${string}`> => {
    // Gas limit and fees come from the live plan (lib/gasPlan.ts), never fixed caps.
    const { gas, fees } = plan;
    if (!activeSigner || !address) throw new Error("Wallet not connected");
    if (!publicClient) throw new Error("Network unavailable");

    setIsPending(true);
    try {
      // Fetch nonce via our public client (ankr) — never through wallet's RPC.
      let nonce: number | undefined;
      try {
        nonce = await publicClient.getTransactionCount({ address, blockTag: "pending" });
      } catch { /* proceed without explicit nonce */ }

      const feeFields =
        fees.type === "eip1559"
          ? { maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas }
          : { maxFeePerGas: fees.gasPrice, maxPriorityFeePerGas: fees.gasPrice };
      const txBase = {
        account: address,
        to: GAME2048_ADDRESS,
        data,
        gas,
        ...feeFields,
        ...(nonce !== undefined ? { nonce } : {}),
        chainId: TARGET_CHAIN.id,
      } as const;

      let hash: `0x${string}`;

      // Magic.link (email wallet) holds private keys server-side and doesn't
      // expose eth_signTransaction. Go straight to eth_sendTransaction with a
      // simple legacy-style tx (gasPrice only, no EIP-1559 fields, no explicit
      // nonce) so Magic's provider can apply chain defaults without confusion.
      //
      // Must use authType, not activeSigner.key — viem's createWalletClient()
      // defaults `key` to "wallet" when unset, so the Magic client from
      // useSigner() is never distinguishable by .key.
      const isMagicWallet = authType === "magic";

      if (isMagicWallet) {
        // Legacy gasPrice from the live plan (live price + 20%). No hard-coded
        // fallback: if fees can't be read, planning fails before we get here.
        const gasPrice = fees.type === "legacy" ? fees.gasPrice : fees.maxFeePerGas;

        hash = await (activeSigner as any).request({
          method: "eth_sendTransaction",
          params: [{
            from:     address,
            to:       GAME2048_ADDRESS,
            data,
            gas:      toHex(gas),
            gasPrice: toHex(gasPrice),
          }],
        }) as `0x${string}`;
      } else {
        try {
          // Primary path: eth_signTransaction (pure crypto, wallet makes zero RPC
          // calls) then we broadcast via ankr — forno never involved.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const signedTx = await (signTransaction as any)(activeSigner, { ...txBase, type: "eip1559" });
          hash = await publicClient.sendRawTransaction({ serializedTransaction: signedTx });
        } catch (signErr: unknown) {
          const msg = ((signErr as Error)?.message ?? "").toLowerCase();
          const code = (signErr as { code?: number })?.code;
          const name = (signErr as { name?: string })?.name ?? "";
          // Not every provider exposes eth_signTransaction. Some reject it as
          // unauthorized (4100), others report method-not-found (-32601), or "not
          // supported". In all cases, fall back to eth_sendTransaction.
          const isUnsupported =
            name === "MethodNotSupportedRpcError" ||
            name === "UnauthorizedProviderError" ||
            code === 4100 ||
            code === -32601 ||
            msg.includes("not supported") ||
            msg.includes("authoriz") ||
            msg.includes("eth_signtransaction");

          if (!isUnsupported) throw signErr;

          // Fallback: wallet doesn't support eth_signTransaction (e.g. Coinbase Wallet).
          // Use eth_sendTransaction directly — wallet handles signing + broadcast via
          // its own RPC (which is not forno, so the signing prompt appears normally).
          hash = await (activeSigner as any).request({
            method: "eth_sendTransaction",
            params: [{
              from:                 address,
              to:                   GAME2048_ADDRESS,
              data,
              gas:                  toHex(gas),
              maxFeePerGas:         toHex(feeFields.maxFeePerGas),
              maxPriorityFeePerGas: toHex(feeFields.maxPriorityFeePerGas),
              chainId:              toHex(TARGET_CHAIN.id),
              type:                 "0x2",
              ...(nonce !== undefined ? { nonce: toHex(nonce) } : {}),
            }],
          }) as `0x${string}`;
        }
      }

      setTxHash(hash);

      // If waitForReceipt, block until the transaction is mined (confirmed)
      if (waitForReceipt) {
        try {
          await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
        } catch (receiptErr) {
          setIsPending(false);
          throw new Error(`Transaction ${hash} failed to confirm: ${(receiptErr as Error).message}`);
        }
      }

      setIsPending(false);
      return hash;
    } catch (e) {
      setIsPending(false);
      throw e;
    }
  }, [publicClient, address, authType]);

  // ── gas preflight ─────────────────────────────────────────────────────────
  // Plans the exact transaction (live gas estimate × live fee cap) and checks
  // the balance a node will demand for it. Returns the plan to broadcast with,
  // or null after telling the player why it can't be sent. An unreadable fee
  // or balance is reported as a network problem, never as "no gas".
  const ensureGas = useCallback(async (
    data: `0x${string}`,
    fallbackGas: bigint,
  ): Promise<TxPlan | null> => {
    if (!address || !publicClient) {
      setError("Network unavailable — please try again.");
      return null;
    }
    const plan = () => planTransaction(publicClient as any, {
      account: address,
      to: GAME2048_ADDRESS,
      data,
      fallbackGas,
      legacy: authType === "magic",
    });
    try {
      let p = await plan();
      logSubmit("hook", `gas plan sufficient=${p.sufficient} balanceWei=${p.balance} requiredWei=${p.requiredWei}`);
      if (p.sufficient) return p;

      // Short: try the GoodDollar faucet first (useGasFaucet). It reports its
      // own progress through setError, and only when a top-up is under way.
      const gasResult = await topUpGasIfNeeded(p.requiredWei, setError);
      if (gasResult.ok) {
        p = await plan();
        if (p.sufficient) {
          setError(null);
          return p;
        }
      }
      // The faucet didn't cover it — fall back to the manual top-up modal so
      // the player is never stuck with just an error. The modal checks against
      // this transaction's requirement when the player says they've topped up.
      triggerNoGas(p.requiredWei);
      setError(
        `This transaction needs up to ${formatCelo(p.requiredWei)} CELO for gas; your wallet has ${formatCelo(p.balance)} CELO. Follow the steps to top up, then try again.`,
      );
      return null;
    } catch (e) {
      console.error("[Game Session] Gas preflight failed:", e);
      setError(
        classifyTxError(e) === "rpc_unavailable"
          ? "Couldn't reach the Celo network to check fees. Check your connection and try again."
          : "Couldn't prepare the transaction. Please try again.",
      );
      return null;
    }
  }, [address, publicClient, authType, topUpGasIfNeeded, triggerNoGas]);

  // ── resume an already-active on-chain session ────────────────────────────
  // The contract allows only one live session per player. If one already
  // exists (e.g. a game abandoned on a refresh, or started on another tab),
  // starting a "new" game would revert. Instead, if we can still recover the
  // committed seed for that session, hand it back to the game so the player
  // keeps playing on the session they already own and can submit at the end.
  // Returns true if the session was resumed; false if its seed is unrecoverable.
  const tryResumeActiveSession = useCallback(
    async (
      seedHash: `0x${string}`,
      onSeedReady: (seed: `0x${string}`) => void,
      knownSeed?: `0x${string}`,
    ): Promise<boolean> => {
      if (!address) return false;

      // A challenge game's seed is known from the challenge itself.
      let candidate: `0x${string}` | null =
        knownSeed && keccak256(knownSeed) === seedHash ? knownSeed : null;

      if (!candidate) try {
        const stored = getUserStorage(address, SESSION_SEED_KEY);
        if (
          stored &&
          stored.startsWith("0x") &&
          keccak256(stored as `0x${string}`) === seedHash
        ) {
          candidate = stored as `0x${string}`;
        }
      } catch { /* ignore — try the next source */ }

      if (!candidate) {
        try {
          const idb = await recoverSeedFromIndexedDB(address);
          if (
            idb &&
            idb.startsWith("0x") &&
            keccak256(idb as `0x${string}`) === seedHash
          ) {
            candidate = idb as `0x${string}`;
          }
        } catch { /* ignore — unrecoverable */ }
      }

      if (!candidate) return false;

      // Re-persist so the durable copy is definitely present for submitScore.
      try { setUserStorage(address, SESSION_SEED_KEY, candidate); } catch { /* ignore */ }
      // Sync the cache to "active" *before* flipping phase, so the phase-sync
      // effect agrees and never bounces us back to "idle".
      let chainStart: bigint | undefined;
      try { chainStart = (await refetchSession())?.data?.startTime; } catch { /* ignore */ }
      if (chainStart !== undefined) ownSessionRef.current = { at: Number(chainStart) * 1000, tab: tabIdRef.current };

      setError(null);
      setIssue(null);
      setSessionStuck(false);
      pendingActionRef.current = null;
      setPhase("active");
      onSeedReady(candidate);
      console.log("[Game Session] Resumed an already-active on-chain session");
      return true;
    },
    [address, refetchSession],
  );

  // ── startSession ─────────────────────────────────────────────────────────
  // onSeedReady is called with the committed seed only after all pre-flight
  // checks pass, so the local game state is always initialised with the seed
  // that actually went on-chain — prevents seed mismatch on submit.
  // With `options.seed` (a challenge), that seed is committed instead of a fresh one. A live session
  // on the same seed is resumed; a live session on another seed is left alone and the player is told
  // to finish it first (lib/challenges.ts challengeStartDecision). A challenge never plays off-chain.
  const startSession = useCallback(
    async (onSeedReady: (seed: `0x${string}`) => void, options?: { seed?: `0x${string}` }) => {
      const fixedSeed = options?.seed;
      if (fixedSeed && (!address || !contractDeployed)) {
        setError("Sign in to play a challenge: the result is recorded on Celo.");
        return;
      }
      if (fixedSeed && isWrongChain) {
        setError("Switch to Celo to play a challenge.");
        return;
      }
      if (!address || !contractDeployed) {
        setError(null);
        setPhase("active");
        onSeedReady(generateSeed());
        return;
      }

      if (isWrongChain) {
        setPhase("active");
        onSeedReady(generateSeed());
        return;
      }

      // The gas check happens after simulation, below, against the exact
      // startSession transaction — before the seed reaches the board.

      const SESSION_TIMEOUT_SECS = 2n * 3600n;
      // Pre-flight: read the session straight from chain (never trust only the
      // wagmi cache — it can be empty, stale, or briefly disabled during a
      // chain switch). If a live session already exists, resume it rather than
      // broadcasting a startSession that the contract would revert. A failed
      // read does NOT block here — the pre-broadcast simulation below is the
      // authoritative gate, so RPC flakiness can't stop a valid player.
      if (publicClient) {
        try {
          const freshSession = await publicClient.readContract({
            address: GAME2048_ADDRESS,
            abi: GAME2048_ABI,
            functionName: "getSession",
            args: [address],
          }) as { active: boolean; startTime: bigint; seedHash: `0x${string}` } | null;

          if (fixedSeed && freshSession) {
            const decision = challengeStartDecision(freshSession, fixedSeed);
            if (decision === "busy") {
              setError(CHALLENGE_BUSY_MESSAGE);
              return;
            }
            if (decision === "resume" && (await tryResumeActiveSession(freshSession.seedHash as `0x${string}`, onSeedReady, fixedSeed))) {
              return;
            }
          } else if (
            freshSession?.active &&
            BigInt(Math.floor(Date.now() / 1000)) <=
              freshSession.startTime + SESSION_TIMEOUT_SECS
          ) {
            const resumed = await tryResumeActiveSession(
              freshSession.seedHash as `0x${string}`,
              onSeedReady,
            );
            if (!resumed) {
              // Couldn't recover the seed on this device. Sync the wagmi cache
              // so the "Session active on-chain" recovery panel (countdown +
              // play-locally) takes over instead of leaving a bare error.
              refetchSession();
              setError(
                "You already have a game in progress on-chain. Submit that game to finish it, or wait for it to expire (up to 2 hours), then start a new game.",
              );
            }
            return;
          }
          // Not active, or already past its 2h timeout — the contract clears an
          // expired session on the next startSession, so fall through and start.
        } catch (err) {
          console.warn("[Game Session] Pre-flight session read failed, deferring to simulation:", err);
        }
      }

      if (!isConnected) {
        setError("Wallet is still connecting — please wait a moment and try again.");
        return;
      }

      if (!signer) {
        const msg = signerError || "Wallet signer not available — please try again.";
        // For Magic users, provide specific guidance since they can't switch wallets
        const errorMsg = authType === "magic" && signerError?.includes("network")
          ? "Magic wallet should auto-connect to Celo. Try refreshing the page."
          : msg;
        setError(errorMsg);
        console.log(`[Game Session] No signer available. authType=${authType}, signerError=${signerError}`);
        return;
      }

      const seed = fixedSeed ?? generateSeed();
      setError(null);
      setSessionStuck(false);
      pendingActionRef.current = "start";
      setPhase("starting");
      console.log(`[Game Session] Starting session with authType=${authType}, chainId=${chainId}`);

      // ── Pre-broadcast simulation — the authoritative gate ──────────────────
      // Mirrors submitScore's simulate-first flow. startSession on the deployed
      // contract can only revert with SessionAlreadyActive (no verification and
      // no gas gate live on it), so decode that here and either resume the
      // existing session or show its real reason — BEFORE we sign, wipe the
      // board, or spend gas. Only a genuine contract revert blocks; an
      // RPC/network error falls through so flaky infra can't stop a valid start.
      if (publicClient) {
        try {
          await publicClient.simulateContract({
            account: address,
            address: GAME2048_ADDRESS,
            abi: GAME2048_ABI,
            functionName: "startSession",
            args: [keccak256(seed)],
          });
        } catch (simErr) {
          const isContractRevert =
            simErr instanceof BaseError &&
            !!simErr.walk((e) => e instanceof ContractFunctionRevertedError);
          if (isContractRevert) {
            const revert = (simErr as BaseError).walk(
              (e) => e instanceof ContractFunctionRevertedError,
            ) as ContractFunctionRevertedError | null;
            const errorName = (revert as { data?: { errorName?: string } } | null)?.data?.errorName;

            // Cache was stale — a live session actually exists. Try to resume it
            // so the player keeps playing instead of hitting a dead end.
            if (errorName === "SessionAlreadyActive") {
              try {
                const fresh = await publicClient.readContract({
                  address: GAME2048_ADDRESS,
                  abi: GAME2048_ABI,
                  functionName: "getSession",
                  args: [address],
                }) as { active: boolean; startTime: bigint; seedHash: `0x${string}` } | null;
                if (fixedSeed && fresh && challengeStartDecision(fresh, fixedSeed) === "busy") {
                  setError(CHALLENGE_BUSY_MESSAGE);
                  setPhase("idle");
                  pendingActionRef.current = null;
                  return;
                }
                if (
                  fresh?.active &&
                  BigInt(Math.floor(Date.now() / 1000)) <= fresh.startTime + 2n * 3600n &&
                  (await tryResumeActiveSession(fresh.seedHash as `0x${string}`, onSeedReady, fixedSeed))
                ) {
                  return;
                }
              } catch { /* fall through to the decoded error */ }
            }

            setError(parseContractError(simErr as Error));
            setPhase("idle");
            pendingActionRef.current = null;
            refetchSession();
            return; // never broadcast a doomed startSession
          }
          // Network/RPC error during simulation — proceed and let the tx decide.
          console.warn("[Game Session] startSession simulation inconclusive, proceeding:", simErr);
        }
      }

      // Gas preflight for this exact transaction, before the seed is stored or
      // handed to the board: if the wallet can't pay, nothing has started.
      const startData = encodeFunctionData({ abi: GAME2048_ABI, functionName: "startSession", args: [keccak256(seed)] });
      const startPlan = await ensureGas(startData, START_SESSION_FALLBACK_GAS);
      if (!startPlan) {
        setPhase("idle");
        pendingActionRef.current = null;
        return;
      }

      lastStartSeedRef.current = seed;
      // Tell other tabs for this wallet that a newer game exists; they show "game is open in another tab".
      if (address) {
        const at = Date.now();
        ownSessionRef.current = { at, tab: tabIdRef.current };
        channelRef.current?.postMessage({ address: address.toLowerCase(), at, tab: tabIdRef.current });
      }
      // Durably persist the committed seed *before* handing it to the game, so a
      // later board reset / remount / "play locally" can't orphan this session.
      try {
        setUserStorage(address, SESSION_SEED_KEY, seed);
        console.log(`[Game Session] Seed stored to localStorage: ${seed.slice(0, 10)}...`);
      } catch (err) {
        console.error("[Game Session] Failed to store seed to localStorage:", err);
      }
      // Also store in IndexedDB as fallback (survives embedded browser clears better than localStorage)
      storeSeedInIndexedDB(address, seed, keccak256(seed))
        .then(() => {
          console.log(`[Game Session] Seed backed up to IndexedDB: ${seed.slice(0, 10)}...`);
        })
        .catch((err) => {
          console.error("[Game Session] Failed to backup seed to IndexedDB:", err);
        });
      console.log(`[Game Session] About to call callback onSeedReady with seed: ${seed.slice(0, 10)}...`);
      onSeedReady(seed);
      console.log(`[Game Session] Callback onSeedReady completed`);

      try {
        await signAndBroadcast(signer, startData, startPlan);
        console.log(`[Game Session] Transaction successful, refetching session to clear cache`);
        // Refetch to clear wagmi's cached session data so submitScore reads the fresh on-chain seed hash
        refetchSession();

        // CRITICAL FIX (2026-08-26): Store seed on server with confirmation.
        // This is now critical because localStorage/IndexedDB can both fail.
        // We verify the POST succeeded before considering the session "ready".
        const seedHash = keccak256(seed);
        try {
          const serverBackupResponse = await fetch("/api/game/seed", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              address,
              seedHash,
              seed,
            }),
            signal: seedApiSignal(),
          });

          if (!serverBackupResponse.ok) {
            console.error("[Game Session] Server seed backup failed with status", {
              status: serverBackupResponse.status,
              statusText: serverBackupResponse.statusText,
            });
            // CRITICAL: This is no longer "non-critical" — without server backup,
            // user only has localStorage/IndexedDB which can both fail.
            // Log prominently so we can track if this is happening.
            showToast(
              "Seed backup to server failed. Your session is less protected against browser storage loss.",
              "warning"
            );
          } else {
            const data = await serverBackupResponse.json();
            if (data.success) {
              console.log("[Game Session] ✓ Seed backed up to server (persistent storage)");
            } else {
              console.warn("[Game Session] Server backup reported failure:", data);
            }
          }
        } catch (err) {
          console.error("[Game Session] Server seed backup exception:", err);
          // Network error — still allow session to proceed (localStorage/IndexedDB exist)
          // but log it prominently
          showToast(
            "Network error backing up seed. Your session relies on browser storage only.",
            "warning"
          );
        }
      } catch (e) {
        if (isInsufficientGasError(e)) triggerNoGas();
        const errMsg = parseContractError(e as Error);

        // If the error is "SessionAlreadyActive", refetch the on-chain session
        // and provide clear guidance on what happened.
        if (errMsg.includes("active session") || errMsg.includes("SessionAlreadyActive")) {
          setError(`A game session is still in progress on-chain. This may happen if:\n• A previous game submission is being mined (wait 30-60 seconds)\n• A session expired before we cleared it locally\n\nPlease try again in a moment, or wait up to 2 hours for the session to expire.`);
          refetchSession();
        } else {
          setError(errMsg);
        }

        if (!errMsg.includes("rejected")) showToast(errMsg, "error");
        setPhase("idle");
        pendingActionRef.current = null;
      }
    },
    [address, isConnected, contractDeployed, isWrongChain, onChainSession, signer, signerError, publicClient, refetchSession, tryResumeActiveSession, signAndBroadcast, triggerNoGas, showToast, ensureGas, authType, chainId],
  );

  // The success path, shared by a normal submit and a submit that the chain shows was already saved.
  const finishSubmitted = useCallback((hash: `0x${string}`, run: SavedRun, route: string) => {
    logSubmit("hook", `finish route=${route} phase=done`);
    pendingActionRef.current = null;
    setSessionStuck(false);
    // Session is spent — drop the durable committed-seed copy.
    try {
      if (address) removeUserStorage(address, SESSION_SEED_KEY);
    } catch { /* ignore */ }
    if (address) {
      clearSeedFromIndexedDB(address).catch(() => { /* ignore cleanup errors */ });
      clearPending("submit", address);
    }
    setIssue(null);
    // Refetch in background: we already know the session is over, so don't block the UI on it.
    refetchSession().catch(() => { /* ignore refetch errors */ });
    setPhase("done");
    showToast("Score submitted!", "success");
    // The run travels with the event, so the celebration never depends on live game state.
    window.dispatchEvent(new CustomEvent("scoreSubmitted", { detail: { txHash: hash, timestamp: Date.now(), route, ...run } }));
    logSubmit("hook", "scoreSubmitted event dispatched");
  }, [address, refetchSession, showToast]);

  // ── submitScore ───────────────────────────────────────────────────────────
  // submitScoreOnce does the work; submitScore (below) guards it so a double
  // tap can't start a second submission while the first is still preparing.
  const submitScoreOnce = useCallback(
    async (gameState: GameState, seed: `0x${string}` | null, undosUsed: number = 0, undoAtSubmitAvailable: boolean = false) => {
      // A submit that was already sent is settled from the chain before anything else: a saved score
      // shows as saved, and nothing is resent on top of a transaction that may still land.
      setIssue(null);
      logSubmit("hook", "submit start");
      if (address) {
        const pending = loadPending("submit", address);
        if (pending) {
          const settled = await settle(recoveryClient(), address, pending, null, Date.now() - pending.sentAt);
          logSubmit("hook", `pending settled verdict=${settled.verdict}`);
          if (settled.verdict === "saved") {
            finishSubmitted(pending.hash, savedRunOf(pending), "recovered-saved");
            return;
          }
          if (settled.verdict === "unconfirmed") {
            setPhase("active");
            setError(STILL_CONFIRMING_TITLE);
            setIssue({ title: STILL_CONFIRMING_TITLE, code: "RCP-PENDING", pending: true });
            return;
          }
          // Reverted, or dropped with the chain showing no score: the earlier attempt is over.
          clearPending("submit", address);
        }
      }
      // Undos taken in this game can be settled only by the undo-at-submit contract function. If it isn't available,
      // refuse rather than submit a plain score that would give the undos back for free.
      const undoBlocker = undoClaimBlocker(undosUsed, undoAtSubmitAvailable);
      if (undoBlocker) {
        setError(undoBlocker);
        return;
      }
      // A finished game with no seed in memory used to return here without a word: Submit did nothing.
      // The seed is kept with the game (useGame), so this means it was lost; say so, and let the seed
      // recovery path below (storage, IndexedDB, server) decide, by treating the missing seed as a mismatch.
      if (!seed) {
        setError("This game's seed isn't in memory. Reload the page and submit again; if it still fails, reconnect your wallet.");
        return;
      }
      if (!address) {
        // Bailing out silently left the player tapping Submit with no feedback.
        setError("Wallet disconnected — reconnect to submit your score.");
        return;
      }
      if (!contractDeployed) {
        setError("Deploy the contract and update GAME2048_ADDRESS to submit scores on-chain.");
        return;
      }
      // The gas check happens after simulation, below, against the exact
      // submitScore transaction.
      if (!isConnected) {
        setError("Wallet is still connecting — please wait a moment and try again.");
        return;
      }

      if (!signer) {
        const msg = signerError || "Wallet signer not available — please try again.";
        const errorMsg = authType === "magic" && signerError?.includes("network")
          ? "Magic wallet should auto-connect to Celo. Try refreshing the page."
          : msg;
        setError(errorMsg);
        console.log(`[Game Session Submit] No signer. authType=${authType}, signerError=${signerError}, chainId=${chainId}`);
        return;
      }

      console.log(`[Game Session Submit] Submitting score with authType=${authType}, chainId=${chainId}, isWrongChain=${isWrongChain}`);

      let session = onChainSession;
      try {
        const result = await refetchSession();
        if (result.data) session = result.data;
      } catch { /* use cached value */ }

      if (!session?.active) {
        failUnsaveable("NO_ACTIVE_SESSION");
        return;
      }

      // Checked before any transaction: a game past the 2-hour limit is never sent, and the player is told why.
      const nowSecs = BigInt(Math.floor(Date.now() / 1000));
      if (nowSecs > session.startTime + 2n * 3600n) {
        failUnsaveable("SESSION_EXPIRED");
        return;
      }

      // Prefer the seed the game handed us; if it doesn't match the committed
      // hash (board was reset / remounted / "played locally"), recover the seed
      // durably stored at startSession. Recovery order: localStorage → IndexedDB → server → error
      let submitSeed = seed;
      console.log(`[Seed Recovery] Submitted seed: ${seed.slice(0, 10)}..., hash: ${keccak256(seed).slice(0, 10)}..., expected hash: ${session.seedHash.slice(0, 10)}...`);
      if (keccak256(submitSeed) !== session.seedHash) {
        console.log(`[Seed Recovery] Seed hash mismatch! Starting recovery process...`);
        let recovered: `0x${string}` | null = null;
        const recoveryLog = {
          address: address.slice(0, 6),
          seedHash: session.seedHash.slice(0, 10),
          timestamp: new Date().toISOString(),
          steps: [] as Array<{ step: string; result: string; details?: string }>,
        };

        // Try localStorage first
        try {
          const stored = getUserStorage(address, SESSION_SEED_KEY);
          if (!stored) {
            recoveryLog.steps.push({
              step: "localStorage",
              result: "not-found",
              details: "No seed in localStorage for this address",
            });
            console.log("[Seed Recovery] localStorage: seed not found", {
              address: address.slice(0, 6),
              seedHash: session.seedHash.slice(0, 10),
            });
          } else if (!stored.startsWith("0x")) {
            recoveryLog.steps.push({
              step: "localStorage",
              result: "invalid-format",
              details: "Stored value is not a valid hex string",
            });
            console.warn("[Seed Recovery] localStorage: invalid format", {
              address: address.slice(0, 6),
              stored: stored.slice(0, 20),
            });
          } else if (keccak256(stored as `0x${string}`) !== session.seedHash) {
            recoveryLog.steps.push({
              step: "localStorage",
              result: "hash-mismatch",
              details: "Stored seed hash does not match session hash",
            });
            console.warn("[Seed Recovery] localStorage: hash mismatch", {
              address: address.slice(0, 6),
              storedHash: keccak256(stored as `0x${string}`).slice(0, 10),
              sessionHash: session.seedHash.slice(0, 10),
            });
          } else {
            recovered = stored as `0x${string}`;
            recoveryLog.steps.push({
              step: "localStorage",
              result: "success",
            });
            console.log("[Seed Recovery] ✓ Seed recovered from localStorage", {
              address: address.slice(0, 6),
              seedHash: session.seedHash.slice(0, 10),
            });
          }
        } catch (err) {
          recoveryLog.steps.push({
            step: "localStorage",
            result: "error",
            details: err instanceof Error ? err.message : String(err),
          });
          console.warn("[Seed Recovery] localStorage: exception", {
            address: address.slice(0, 6),
            error: err instanceof Error ? err.message : String(err),
          });
        }

        // If localStorage failed, try IndexedDB (survives embedded-browser clears better)
        if (!recovered) {
          try {
            const indexedDbSeed = await recoverSeedFromIndexedDB(address);
            if (!indexedDbSeed) {
              recoveryLog.steps.push({
                step: "IndexedDB",
                result: "not-found",
                details: "No seed in IndexedDB for this address",
              });
              console.log("[Seed Recovery] IndexedDB: seed not found", {
                address: address.slice(0, 6),
                seedHash: session.seedHash.slice(0, 10),
              });
            } else if (!indexedDbSeed.startsWith("0x")) {
              recoveryLog.steps.push({
                step: "IndexedDB",
                result: "invalid-format",
              });
              console.warn("[Seed Recovery] IndexedDB: invalid format", {
                address: address.slice(0, 6),
              });
            } else if (
              keccak256(indexedDbSeed as `0x${string}`) !== session.seedHash
            ) {
              recoveryLog.steps.push({
                step: "IndexedDB",
                result: "hash-mismatch",
              });
              console.warn("[Seed Recovery] IndexedDB: hash mismatch", {
                address: address.slice(0, 6),
                storedHash: keccak256(indexedDbSeed as `0x${string}`).slice(0, 10),
                sessionHash: session.seedHash.slice(0, 10),
              });
            } else {
              recovered = indexedDbSeed as `0x${string}`;
              recoveryLog.steps.push({
                step: "IndexedDB",
                result: "success",
              });
              console.log(
                "[Seed Recovery] ✓ Seed recovered from IndexedDB (localStorage was lost)",
                {
                  address: address.slice(0, 6),
                  seedHash: session.seedHash.slice(0, 10),
                }
              );
            }
          } catch (err) {
            recoveryLog.steps.push({
              step: "IndexedDB",
              result: "error",
              details: err instanceof Error ? err.message : String(err),
            });
            console.error("[Seed Recovery] IndexedDB: exception", {
              address: address.slice(0, 6),
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }

        // If both client-side fallbacks fail, try server-side seed backup (final resort)
        if (!recovered) {
          try {
            console.log("[Seed Recovery] Attempting server-side recovery...", {
              address: address.slice(0, 6),
              seedHash: session.seedHash.slice(0, 10),
            });
            const response = await fetch(
              `/api/game/seed?address=${encodeURIComponent(address)}&seedHash=${encodeURIComponent(session.seedHash)}`,
              { signal: seedApiSignal() },
            );
            if (!response.ok) {
              recoveryLog.steps.push({
                step: "server",
                result: `http-${response.status}`,
                details: response.statusText,
              });
              console.log("[Seed Recovery] Server: HTTP error", {
                address: address.slice(0, 6),
                status: response.status,
                statusText: response.statusText,
              });
            } else {
              const data = (await response.json()) as { seed?: string };
              if (!data.seed) {
                recoveryLog.steps.push({
                  step: "server",
                  result: "empty-response",
                  details: "Server returned empty seed",
                });
                console.log("[Seed Recovery] Server: empty response", {
                  address: address.slice(0, 6),
                });
              } else if (!data.seed.startsWith("0x")) {
                recoveryLog.steps.push({
                  step: "server",
                  result: "invalid-format",
                });
                console.warn("[Seed Recovery] Server: invalid format", {
                  address: address.slice(0, 6),
                });
              } else if (keccak256(data.seed as `0x${string}`) !== session.seedHash) {
                recoveryLog.steps.push({
                  step: "server",
                  result: "hash-mismatch",
                });
                console.warn("[Seed Recovery] Server: hash mismatch", {
                  address: address.slice(0, 6),
                  serverHash: keccak256(data.seed as `0x${string}`).slice(0, 10),
                  sessionHash: session.seedHash.slice(0, 10),
                });
              } else {
                recovered = data.seed as `0x${string}`;
                recoveryLog.steps.push({
                  step: "server",
                  result: "success",
                });
                console.log(
                  "[Seed Recovery] ✓ Seed recovered from server (all client storage was lost)",
                  {
                    address: address.slice(0, 6),
                    seedHash: session.seedHash.slice(0, 10),
                  }
                );
              }
            }
          } catch (err) {
            recoveryLog.steps.push({
              step: "server",
              result: "error",
              details: err instanceof Error ? err.message : String(err),
            });
            console.error("[Seed Recovery] Server: exception", {
              address: address.slice(0, 6),
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }

        if (recovered) {
          submitSeed = recovered;
          // Log summary of successful recovery
          console.log("[Seed Recovery] SUMMARY: Recovery successful", recoveryLog);
        } else {
          // Log summary of failed recovery for support debugging
          console.error("[Seed Recovery] SUMMARY: All recovery methods failed", recoveryLog);
          failUnsaveable("SEED_LOST");
          setSessionStuck(true);
          return;
        }
      }

      // Build the exact args we'll submit, clamped to the contract's accepted
      // ranges so a stray value can't trigger an on-chain revert:
      //   moveCount 1–10 000 · highestTile a power of 2 in 2–131 072
      //   comboMoves ≤ moveCount
      const moveCount = Math.min(Math.max(Math.round(gameState.moveCount) || 1, 1), 10_000);
      const highestTile = gameState.highestTile;
      const comboMoves = Math.min(Math.max(Math.round(gameState.maxCombo ?? 0) || 0, 0), moveCount);
      const args = [
        BigInt(Math.max(Math.round(gameState.score) || 0, 0)),
        highestTile,
        BigInt(moveCount),
        submitSeed,
        BigInt(comboMoves),
      ] as const;

      // Simulate against ankr first — this decodes the exact custom error
      // (InvalidTileValue, NoActiveSession, …) so the user sees a real reason
      // instead of a silently-reverting tx that hangs on "Submitting…".
      // Only block on a genuine contract revert; a flaky-RPC/network error
      // shouldn't stop a valid submission, so in that case we fall through.
      // Undos used this game are paid for here, in the submission itself
      // (submitScoreWithUndos), only after the undo-at-submit upgrade — App
      // passes a count only when the contract supports it.
      const withUndos = undosUsed > 0;
      const undoArgs = [...args, BigInt(undosUsed)] as const;
      try {
        if (withUndos) {
          await publicClient!.simulateContract({
            account: address,
            address: GAME2048_ADDRESS,
            abi: GAME2048_MERGED_ABI,
            functionName: "submitScoreWithUndos",
            args: undoArgs,
          });
        } else {
          await publicClient!.simulateContract({
            account: address,
            address: GAME2048_ADDRESS,
            abi: GAME2048_ABI,
            functionName: "submitScore",
            args,
          });
        }
      } catch (simErr) {
        const revert =
          simErr instanceof BaseError
            ? (simErr.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null)
            : null;
        if (revert) {
          const name = (revert as { data?: { errorName?: string } }).data?.errorName;
          const unsaveable = unsaveableKeyForRevert(name ?? null);
          if (unsaveable) {
            failUnsaveable(unsaveable);
            return; // a run that can't be saved is not sent again
          }
          setIssue({ title: null, code: errorCodeFor("simulate", simErr), pending: false });
          setError(name === "InsufficientUndoCredits"
            ? `This game used ${undosUsed} undo${undosUsed === 1 ? "" : "s"}, but your wallet doesn't hold that many credits. Buy more in the shop, then submit again.`
            : parseContractError(simErr as Error));
          return; // don't send a doomed transaction
        }
        // Network/RPC error during simulation — proceed and let the tx decide.
      }

      // Gas preflight for this exact transaction (live estimate × live fees).
      const submitData = withUndos
        ? encodeFunctionData({ abi: GAME2048_MERGED_ABI, functionName: "submitScoreWithUndos", args: undoArgs })
        : encodeFunctionData({ abi: GAME2048_ABI, functionName: "submitScore", args });
      const submitPlan = await ensureGas(submitData, SUBMIT_SCORE_FALLBACK_GAS);
      if (!submitPlan) return;

      setError(null);
      pendingActionRef.current = "submit";
      setPhase("submitting");
      submissionInProgressRef.current = true;

      // Re-check chain right before submission, not just from initialization
      // (chainId can change between hook init and when user clicks Submit)
      if (authType !== "magic" && chainId !== undefined && chainId !== TARGET_CHAIN.id) {
        setPhase("active");
        setError("Wrong network — please switch to Celo mainnet in your wallet.");
        submissionInProgressRef.current = false;
        return;
      }

      let stage: SubmitStageName = "send";
      let txSucceeded = false;
      try {
        if (!publicClient) throw new Error("Network unavailable");
        // Recorded before the send, so a lost response can still be settled from the chain.
        const fromBlock = await publicClient.getBlockNumber().then((n) => (n - 5n).toString()).catch(() => null);
        const hash = await signAndBroadcast(
          signer,
          submitData,
          submitPlan,
          false, // don't wait for receipt yet; show sending state first
        );
        const sent: PendingTx = { kind: "submit", hash, sentAt: Date.now(), fromBlock, score: args[0].toString(), highestTile: Number(highestTile), moves: moveCount };
        savePending(address, sent);
        logSubmit("hook", "sent (wallet returned hash)");

        // Transaction sent — now show "Finalizing..." while waiting for receipt
        setPhase("finalizing");
        stage = "receipt";
        // Capped wait; then the chain decides. A missing answer is not a failure: the transaction may still land.
        logSubmit("hook", "waiting for receipt (capped)");
        const known = await waitForReceiptCapped(publicClient, hash, CONFIRM_CAP_MS);
        logSubmit("hook", `capped wait ended known=${known ?? "none"}; checking chain`);
        const settled = await settle(recoveryClient(), address, sent, known, 0);
        logSubmit("hook", `receipt settled verdict=${settled.verdict} known=${known ?? "none"}`);

        if (settled.verdict === "saved") {
          txSucceeded = true;
          finishSubmitted(hash, savedRunOf(sent), "receipt-saved");
          submissionInProgressRef.current = false;
          return;
        }
        if (settled.verdict === "reverted") {
          clearPending("submit", address);
          const reason = settled.reason ?? "REVERTED";
          setIssue({ title: null, code: `RCP-${reason.replace(/[^A-Za-z0-9_]/g, "").toUpperCase().slice(0, 24)}`, pending: false });
          setError("Score submission reverted on-chain. Your session is still open — try submitting again.");
          reportClientError({ code: `RCP-${reason.replace(/[^A-Za-z0-9_]/g, "").toUpperCase().slice(0, 24)}`, stage: "receipt", errorName: "Reverted", revertReason: settled.reason, walletType: authType === "magic" ? "magic" : "wallet", appVersion: APP_VERSION });
          setPhase("active");
          pendingActionRef.current = null;
          submissionInProgressRef.current = false;
          return;
        }
        // Unconfirmed: keep the record, show the cap message, and let the player check again.
        setPhase("active");
        setError(STILL_CONFIRMING_TITLE);
        setIssue({ title: STILL_CONFIRMING_TITLE, code: "RCP-PENDING", pending: true });
        pendingActionRef.current = null;
        submissionInProgressRef.current = false;
      } catch (e) {
        const error = e as Error;
        const code = errorCodeFor(stage, error);
        console.error(`[Game Session Submit] Score submission failed for ${address}:`, {
          message: error.message,
          code: (error as any).code,
          name: error.name,
          isGasError: isInsufficientGasError(error),
          authType,
          chainId,
        });

        if (isInsufficientGasError(error)) triggerNoGas();
        const errMsg = parseContractError(error);

        setError(errMsg);
        setIssue({ title: null, code, pending: false });
        // Wallet context for support: public address, connector id, chain, and the RPC host only.
        const context = {
          walletAddress: address,
          walletConnector: connector?.id ?? connector?.name,
          chainId,
          rpcHost: rpcHostOf(error) ?? undefined,
        };
        const report: ClientErrorReport = { code, stage, errorName: error.name || "Error", revertReason: revertNameOf(error), walletType: authType === "magic" ? "magic" : "wallet", appVersion: APP_VERSION, detail: redactDetail(error.message ?? ""), ...context };
        lastFailureRef.current = report;
        if (classifyTxError(error) !== "user_rejected") {
          // Automatic reports carry no raw text; the player's own Report problem tap adds it.
          reportClientError({ ...report, detail: null });
        }
        // ALWAYS show the error toast (removed the rejection filter so users see all errors)
        showToast(errMsg, "error");
        // Only reset phase to "active" if the transaction actually failed.
        // If txSucceeded=true, a downstream step threw after the score was saved; don't revert the phase.
        if (!txSucceeded) {
          setPhase("active");
        }
        pendingActionRef.current = null;
        submissionInProgressRef.current = false;
      }
    },
    [address, isConnected, contractDeployed, signer, signerError, publicClient, onChainSession, refetchSession, signAndBroadcast, triggerNoGas, showToast, ensureGas, authType, chainId, connector, isWrongChain, finishSubmitted],
  );

  // One submission at a time, from the first tap: the gas check, seed recovery
  // and simulation all run before the transaction's own pending state begins,
  // so without this a second tap could start a second, reverting submission.
  const submitInFlightRef = useRef(false);
  const [submitBusy, setSubmitBusy] = useState(false);
  const submitScore = useCallback(
    async (gameState: GameState, seed: `0x${string}` | null, undosUsed: number = 0, undoAtSubmitAvailable: boolean = false) => {
      await runExclusive(submitInFlightRef, () => submitScoreOnce(gameState, seed, undosUsed, undoAtSubmitAvailable), setSubmitBusy);
    },
    [submitScoreOnce],
  );

  // ── spendUndoCredit ──────────────────────────────────────────────────
  // Spends one on-chain undo credit: consumeUndo(player), simulated first, gas-planned like every other
  // transaction, and confirmed before returning true. The caller reverts the move only after this succeeds,
  // so a failed or rejected transaction never costs the player their move or their credit.
  const undoInFlightRef = useRef(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const spendUndoCredit = useCallback(async (): Promise<boolean> => {
    let spent = false;
    await runExclusive(undoInFlightRef, async () => {
      if (!address || !contractDeployed) return;
      if (isWrongChain) {
        setError("Wrong network — please switch to Celo mainnet in your wallet.");
        return;
      }
      if (!signer || !publicClient) {
        setError(signerError || "Wallet signer not available — please try again.");
        return;
      }

      const args = [address] as const;
      try {
        await publicClient.simulateContract({
          account: address,
          address: GAME2048_ADDRESS,
          abi: GAME2048_MERGED_ABI,
          functionName: "consumeUndo",
          args,
        });
      } catch (simErr) {
        const revert =
          simErr instanceof BaseError
            ? (simErr.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null)
            : null;
        if (revert) {
          const name = (revert as { data?: { errorName?: string } }).data?.errorName;
          setError(name === "InsufficientUndoCredits"
            ? "You have no undo credits left. Get more in the shop."
            : parseContractError(simErr as Error));
          return;
        }
        // RPC hiccup during simulation: let the transaction decide.
      }

      const data = encodeFunctionData({ abi: GAME2048_MERGED_ABI, functionName: "consumeUndo", args });
      const plan = await ensureGas(data, CONSUME_UNDO_FALLBACK_GAS);
      if (!plan) return;

      setError(null);
      try {
        const hash = await signAndBroadcast(signer, data, plan, false);
        let receipt;
        try {
          receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
        } catch (receiptErr) {
          if (classifyTxError(receiptErr) !== "receipt_timeout") throw receiptErr;
          setError(`Still confirming your undo (tx ${hash.slice(0, 10)}…). Please wait.`);
          receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
        }
        if (receipt.status === "reverted") {
          setError("Undo failed on-chain. Your move and credit are unchanged.");
          return;
        }
        setError(null);
        spent = true;
      } catch (e) {
        if (isInsufficientGasError(e)) triggerNoGas();
        const kind = classifyTxError(e);
        if (kind === "user_rejected") {
          setError(null); // cancelled: nothing changed
        } else if (kind === "receipt_timeout") {
          setError("Couldn't confirm the undo yet. Your move was not reverted; your credit count updates once it confirms.");
        } else {
          setError(parseContractError(e as Error));
        }
      }
    }, setUndoBusy);
    return spent;
  }, [address, contractDeployed, isWrongChain, signer, signerError, publicClient, ensureGas, signAndBroadcast, triggerNoGas]);

  const reset = useCallback(() => {
    setPhase("idle");
    pendingActionRef.current = null;
    setError(null);
    setIssue(null);
    setSessionStuck(false);
    resetWrite();
  }, [resetWrite]);

  const switchToTargetChain = useCallback(() => {
    switchChain({ chainId: TARGET_CHAIN.id });
  }, [switchChain]);

  const SESSION_TIMEOUT_SECS = 2 * 60 * 60;
  const sessionExpiresAt = onChainSession?.active
    ? Number(onChainSession.startTime) + SESSION_TIMEOUT_SECS
    : null;
  const sessionExpired =
    sessionExpiresAt !== null && Date.now() / 1000 > sessionExpiresAt;

  // Sends the last failure's details (redacted) to /api/client-error. The player sees a confirmation only.
  const reportProblem = useCallback((): boolean => {
    const failure = lastFailureRef.current;
    if (!failure) return false;
    reportClientError({ ...failure, detail: failure.detail ?? null, reported: true });
    return true;
  }, []);

  return {
    phase,
    reportProblem,
    // Busy from the first tap on Submit, not only while the tx is broadcasting,
    // so the Submit button can't be pressed twice.
    isPending: isPending || submitBusy,
    spendUndoCredit,
    undoBusy,
    isSwitchPending,
    isWrongChain,
    txHash,
    error,
    // A plain error with no issue of its own (a gate message) is shown as the sheet's title.
    issue: issue ?? (error ? { title: error, code: "GATE-SUBMIT", pending: false } : null),
    startSession,
    submitScore,
    reset,
    onChainSession,
    sessionExpiresAt,
    sessionExpired,
    sessionStuck,
    switchToTargetChain,
  };
}

export function parseContractError(error: Error): string {
  if (error instanceof PlayerFacingError) return error.message;
  if (error instanceof BaseError) {
    const revert = error.walk(
      (e): e is ContractFunctionRevertedError =>
        e instanceof ContractFunctionRevertedError,
    );
    if (revert) {
      const r = revert as {
        data?: { errorName?: string; args?: unknown[] };
        reason?: string;
        raw?: string;
        signature?: string;
      };
      const errorName = r.data?.errorName;
      switch (errorName) {
        case "NotVerifiedHuman":
          return "Your GoodDollar account is not verified, or you're using a linked wallet that can't submit scores. Scores can only be submitted from the primary verified account. Visit gooddollar.org to verify, or switch to your verified wallet if you have one.";
        case "SessionAlreadyActive":  return "You already have a game in progress on-chain. Submit that game to finish it, or wait for it to expire (up to 2 hours), then start a new game.";
        case "NoActiveSession":       return "No active session found. Start a new game first.";
        case "SessionExpired":        return "Your session expired — start a new game.";
        case "InvalidSeed":           return "Seed mismatch. Don't clear your browser storage mid-game.";
        case "InvalidMoveCount":      return "Invalid move count submitted.";
        case "InvalidComboCount":     return "Invalid combo count submitted.";
        case "InvalidTileValue":      return "Invalid tile value submitted.";
      }
      // Decoded a custom error we don't have a friendly message for — surface
      // its name so we know exactly what reverted.
      if (errorName) return `Contract reverted: ${errorName}`;
      // Error(string) revert (require with a message)
      if (r.reason) return `Contract reverted: ${r.reason}`;
      // Couldn't decode the revert data — surface a clean, generic message.
      return "Score submission failed on-chain. Please try again or contact support.";
    }
    if (error.walk((e) => (e as { name?: string }).name === "UserRejectedRequestError"))
      return "You rejected the transaction in your wallet.";
  }

  const msg = error.message ?? "";
  if (msg.includes("NotVerifiedHuman"))
    return "Your GoodDollar account is not verified. Visit gooddollar.org to verify.";
  if (msg.includes("SessionAlreadyActive")) return "Active session on-chain. Auto-expires in 2 hours.";
  if (msg.includes("rejected") || msg.includes("denied") || msg.includes("cancelled"))
    return "You rejected the transaction.";
  if (msg.includes("signTransaction") || msg.includes("eth_signTransaction") || msg.includes("not supported"))
    return "Your wallet doesn't support transaction signing. Try MetaMask on Celo Mainnet.";
  if (msg.includes("resource not available") || msg.includes("too many errors"))
    return "Celo RPC unavailable. Check your wallet's Celo RPC is set to https://rpc.ankr.com/celo";
  if (msg.includes("fee cap") || msg.includes("base fee"))
    return "Gas price too low for the current network. Please try again in a moment.";
  // An RPC/wallet endpoint refused the request (HTTP 400 etc.). Checked before the generic
  // "network" match below, so it gets the specific line instead.
  if (isRpcRejection(msg)) return RPC_REJECTED_MESSAGE;
  // Distinguish provider/wallet errors ("invalid chain ID") from genuine network mismatches
  // If the error is from the provider during signing, it's likely already checked client-side
  if (msg.includes("wrong network") || msg.includes("switch network") || msg.includes("switch to"))
    return msg; // Provider gave specific instruction — pass through as-is
  if (msg.includes("chain") || msg.includes("network")) {
    // Generic "chain"/"network" error from provider — likely network problem, not user mismatch
    return "Network error during submission. Check your connection and try again.";
  }
  if (msg.includes("timeout") || msg.includes("Timeout"))
    return "Transaction took too long to complete. Your score may still be submitted — check your game history.";

  // Never show raw RPC/viem text to the player. The details go to Report problem instead.
  return playerMessageFor(msg) ?? SUBMIT_FAILED_MESSAGE;
}
