/**
 * Merkle trees for BlockSlideBadges' two list badges (docs/design/ACHIEVEMENT_BADGES.md):
 *
 *   Race top 10 (claimRace)            leaf keccak256(bytes.concat(keccak256(abi.encode(address player, uint32 raceId))))
 *   First UBI contribution (claimUbi…) leaf keccak256(bytes.concat(keccak256(abi.encode(address player))))
 *
 * Both are the contract's own leaf functions and OpenZeppelin's StandardMerkleTree leaves for
 * ["address", "uint32"] and ["address"]. Inner nodes hash the sorted pair, as MerkleProof.verify does.
 * Wallets are sorted by address first, so the same list in any order gives the same root. A lone last
 * node on a level is carried up unchanged (the construction contracts/BlockSlideBadges.t.sol's
 * TestMerkle also uses).
 */
import { concat, encodeAbiParameters, getAddress, isAddress, keccak256, type Address, type Hex } from "viem";

export const RACE_BADGE_BASE = 1000;
export const UBI_CONTRIBUTOR_BADGE = 8;
export const MAX_RACE_WINNERS = 10;

export interface BadgeTree {
  badgeId: number;
  root: Hex;
  /** Checksummed wallet → proof, in address order. */
  proofs: Record<Address, Hex[]>;
}

export interface RaceTree extends BadgeTree {
  raceId: number;
}

export function raceLeaf(raceId: number, player: Address): Hex {
  return keccak256(keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint32" }], [player, raceId])));
}

export function ubiContributorLeaf(player: Address): Hex {
  return keccak256(keccak256(encodeAbiParameters([{ type: "address" }], [player])));
}

export function hashPair(a: Hex, b: Hex): Hex {
  return BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a]));
}

function up(level: Hex[]): Hex[] {
  const next: Hex[] = [];
  for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? hashPair(level[i], level[i + 1]) : level[i]);
  return next;
}

/** What MerkleProof.verify computes: the leaf folded with each proof element. */
export function rootFromProof(leaf: Hex, proof: readonly Hex[]): Hex {
  return proof.reduce<Hex>((node, sibling) => hashPair(node, sibling), leaf);
}

export function assertRaceId(raceId: number): void {
  if (!Number.isInteger(raceId) || raceId < 1 || raceId > 0xffff_ffff) {
    throw new Error(`Race id must be a whole number from 1 to 4294967295, got ${raceId}`);
  }
}

/** Checksummed, de-duplicated (refused, not merged) and sorted by address. Refuses an empty list. */
export function normaliseWallets(wallets: readonly string[]): Address[] {
  if (wallets.length === 0) throw new Error("The list is empty");
  const players: Address[] = [];
  const seen = new Set<string>();
  for (const w of wallets) {
    if (!isAddress(w, { strict: false })) throw new Error(`Not an address: ${w}`);
    const a = getAddress(w);
    if (seen.has(a)) throw new Error(`Listed twice: ${a}`);
    seen.add(a);
    players.push(a);
  }
  return players.sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1));
}

function buildTree(badgeId: number, wallets: readonly string[], leafOf: (p: Address) => Hex): BadgeTree {
  const players = normaliseWallets(wallets);
  const leaves = players.map(leafOf);
  const levels: Hex[][] = [leaves];
  while (levels[levels.length - 1].length > 1) levels.push(up(levels[levels.length - 1]));
  const root = levels[levels.length - 1][0];

  const proofs: Record<Address, Hex[]> = {};
  players.forEach((p, index) => {
    const proof: Hex[] = [];
    let i = index;
    for (const level of levels.slice(0, -1)) {
      const sibling = i ^ 1;
      if (sibling < level.length) proof.push(level[sibling]);
      i = Math.floor(i / 2);
    }
    if (rootFromProof(leaves[index], proof) !== root) throw new Error(`Internal error: proof for ${p} doesn't reach the root`);
    proofs[p] = proof;
  });
  return { badgeId, root, proofs };
}

/** Build the tree for one race. Refuses bad addresses, duplicates, an empty list or more than `max` wallets. */
export function buildRaceTree(raceId: number, wallets: readonly string[], max = MAX_RACE_WINNERS): RaceTree {
  assertRaceId(raceId);
  if (wallets.length > max) throw new Error(`The list has ${wallets.length} wallets; a race badge goes to at most ${max}`);
  return { raceId, ...buildTree(RACE_BADGE_BASE + raceId, wallets, (p) => raceLeaf(raceId, p)) };
}

/** Build the UBI contributor tree. Refuses bad addresses, duplicates or an empty list. */
export function buildUbiTree(wallets: readonly string[]): BadgeTree {
  return buildTree(UBI_CONTRIBUTOR_BADGE, wallets, ubiContributorLeaf);
}
