/**
 * List badge proofs, checked the way BlockSlideBadges checks them (docs/design/ACHIEVEMENT_BADGES.md):
 *
 *   Race top 10 (claimRace)                 leaf keccak256(bytes.concat(keccak256(abi.encode(address, uint32 raceId))))
 *   First UBI contribution (claimUbiContributor)  leaf keccak256(bytes.concat(keccak256(abi.encode(address))))
 *
 * Inner nodes hash the sorted pair (OpenZeppelin MerkleProof). badges.test.ts pins trees that
 * test/BlockSlideBadges.ts also pins and claims on the contract, so these checks, the list builder
 * (scripts/badges/badgeTrees.ts) and the contract agree.
 */
import { concat, encodeAbiParameters, getAddress, isAddress, isHex, keccak256, type Address, type Hex } from "viem";

export const RACE_BADGE_BASE = 1000;
export const UBI_CONTRIBUTOR_BADGE = 8;

export function raceBadgeId(raceId: number): number {
  return RACE_BADGE_BASE + raceId;
}

export function raceLeaf(raceId: number, player: Address): Hex {
  return keccak256(keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint32" }], [player, raceId])));
}

export function ubiContributorLeaf(player: Address): Hex {
  return keccak256(keccak256(encodeAbiParameters([{ type: "address" }], [player])));
}

function hashPair(a: Hex, b: Hex): Hex {
  return BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a]));
}

function reaches(leaf: Hex, proof: readonly Hex[], root: Hex): boolean {
  return proof.reduce<Hex>((node, sibling) => hashPair(node, sibling), leaf).toLowerCase() === root.toLowerCase();
}

/** Whether `proof` takes `player`'s leaf for `raceId` to `root`, as MerkleProof.verify would decide. */
export function proofReachesRoot(raceId: number, player: Address, proof: readonly Hex[], root: Hex): boolean {
  return reaches(raceLeaf(raceId, player), proof, root);
}

/** frontend/public/badges/races/<raceId>.json, written by scripts/badges/race-root.ts. */
export interface RaceProofFile {
  raceId: number;
  badgeId: number;
  title: string;
  root: Hex;
  proofs: Record<string, Hex[]>;
}

/** frontend/public/badges/lists/ubi-contributors.json, written by scripts/badges/ubi-root.ts. */
export interface UbiProofFile {
  badgeId: number;
  root: Hex;
  proofs: Record<string, Hex[]>;
}

const isBytes32 = (v: unknown): v is Hex => typeof v === "string" && isHex(v, { strict: true }) && v.length === 66;

function parseProofs(value: unknown): Record<string, Hex[]> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const proofs: Record<string, Hex[]> = {};
  for (const [wallet, proof] of Object.entries(value as Record<string, unknown>)) {
    if (!isAddress(wallet, { strict: false }) || !Array.isArray(proof) || !proof.every(isBytes32)) return null;
    proofs[getAddress(wallet)] = proof;
  }
  return proofs;
}

/** The file, if it is well formed and for `raceId`; null otherwise (a claim is then never offered). */
export function parseRaceProofFile(json: unknown, raceId: number): RaceProofFile | null {
  if (!json || typeof json !== "object") return null;
  const f = json as Record<string, unknown>;
  if (f.raceId !== raceId || f.badgeId !== raceBadgeId(raceId) || typeof f.title !== "string" || !isBytes32(f.root)) return null;
  const proofs = parseProofs(f.proofs);
  return proofs ? { raceId, badgeId: raceBadgeId(raceId), title: f.title, root: f.root, proofs } : null;
}

/** The contributor file, if it is well formed; null otherwise (a claim is then never offered). */
export function parseUbiProofFile(json: unknown): UbiProofFile | null {
  if (!json || typeof json !== "object") return null;
  const f = json as Record<string, unknown>;
  if (f.badgeId !== UBI_CONTRIBUTOR_BADGE || !isBytes32(f.root)) return null;
  const proofs = parseProofs(f.proofs);
  return proofs ? { badgeId: UBI_CONTRIBUTOR_BADGE, root: f.root, proofs } : null;
}

const rootIsLive = (fileRoot: Hex, onChainRoot: Hex | null | undefined) =>
  !!onChainRoot && BigInt(onChainRoot) !== 0n && onChainRoot.toLowerCase() === fileRoot.toLowerCase();

/**
 * `player`'s proof from the file, only if it reaches the file's root AND that root is the one set
 * on-chain (`onChainRoot`). Anything else returns null, so the app never offers a claim that would revert.
 */
export function claimableProof(file: RaceProofFile, player: string, onChainRoot: Hex | null | undefined): Hex[] | null {
  if (!rootIsLive(file.root, onChainRoot) || !isAddress(player, { strict: false })) return null;
  const wallet = getAddress(player);
  const proof = file.proofs[wallet];
  return proof && proofReachesRoot(file.raceId, wallet, proof, file.root) ? proof : null;
}

/** The same rule for the contributor list. */
export function claimableUbiProof(file: UbiProofFile, player: string, onChainRoot: Hex | null | undefined): Hex[] | null {
  if (!rootIsLive(file.root, onChainRoot) || !isAddress(player, { strict: false })) return null;
  const wallet = getAddress(player);
  const proof = file.proofs[wallet];
  return proof && reaches(ubiContributorLeaf(wallet), proof, file.root) ? proof : null;
}
