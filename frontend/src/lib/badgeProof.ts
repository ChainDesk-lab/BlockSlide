/**
 * Race badge proofs, checked the way BlockSlideBadges.claimRace checks them (docs/design/ACHIEVEMENT_BADGES.md).
 * badges.test.ts pins a tree that test/BlockSlideBadges.ts also pins and claims on the contract, so this
 * check, the list builder (scripts/badges/raceTree.ts) and the contract agree.
 *
 * Leaf: keccak256(bytes.concat(keccak256(abi.encode(address player, uint32 raceId)))); inner nodes hash
 * the sorted pair (OpenZeppelin MerkleProof).
 */
import { concat, encodeAbiParameters, getAddress, isAddress, isHex, keccak256, type Address, type Hex } from "viem";

export const RACE_BADGE_BASE = 1000;

export function raceBadgeId(raceId: number): number {
  return RACE_BADGE_BASE + raceId;
}

export function raceLeaf(raceId: number, player: Address): Hex {
  return keccak256(keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint32" }], [player, raceId])));
}

function hashPair(a: Hex, b: Hex): Hex {
  return BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a]));
}

/** Whether `proof` takes `player`'s leaf for `raceId` to `root`, as MerkleProof.verify would decide. */
export function proofReachesRoot(raceId: number, player: Address, proof: readonly Hex[], root: Hex): boolean {
  const top = proof.reduce<Hex>((node, sibling) => hashPair(node, sibling), raceLeaf(raceId, player));
  return top.toLowerCase() === root.toLowerCase();
}

/** frontend/public/badges/races/<raceId>.json, written by scripts/badges/race-root.ts. */
export interface RaceProofFile {
  raceId: number;
  badgeId: number;
  title: string;
  root: Hex;
  proofs: Record<string, Hex[]>;
}

const isBytes32 = (v: unknown): v is Hex => typeof v === "string" && isHex(v, { strict: true }) && v.length === 66;

/** The file, if it is well formed and for `raceId`; null otherwise (a claim is then never offered). */
export function parseRaceProofFile(json: unknown, raceId: number): RaceProofFile | null {
  if (!json || typeof json !== "object") return null;
  const f = json as Record<string, unknown>;
  if (f.raceId !== raceId || f.badgeId !== raceBadgeId(raceId) || typeof f.title !== "string" || !isBytes32(f.root)) return null;
  if (!f.proofs || typeof f.proofs !== "object" || Array.isArray(f.proofs)) return null;
  const proofs: Record<string, Hex[]> = {};
  for (const [wallet, proof] of Object.entries(f.proofs as Record<string, unknown>)) {
    if (!isAddress(wallet, { strict: false }) || !Array.isArray(proof) || !proof.every(isBytes32)) return null;
    proofs[getAddress(wallet)] = proof;
  }
  return { raceId, badgeId: raceBadgeId(raceId), title: f.title, root: f.root, proofs };
}

/**
 * `player`'s proof from the file, only if it reaches the file's root AND that root is the one set
 * on-chain (`onChainRoot`). Anything else returns null, so the app never offers a claim that would revert.
 */
export function claimableProof(file: RaceProofFile, player: string, onChainRoot: Hex | null | undefined): Hex[] | null {
  if (!onChainRoot || BigInt(onChainRoot) === 0n || onChainRoot.toLowerCase() !== file.root.toLowerCase()) return null;
  if (!isAddress(player, { strict: false })) return null;
  const wallet = getAddress(player);
  const proof = file.proofs[wallet];
  if (!proof || !proofReachesRoot(file.raceId, wallet, proof, file.root)) return null;
  return proof;
}
