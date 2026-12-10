/**
 * Shared constants and read-only checks for the achievement badges go-live
 * (docs/runbooks/BADGES_GO_LIVE_RUNBOOK.md). Used by check-badges.ts, make-badges-safe-batch.ts and the fork
 * rehearsal (scripts/checks/rehearse-badges.ts). Nothing here signs or sends.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { encodeFunctionData, getAddress, keccak256, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { buildRaceTree, buildUbiTree, RACE_BADGE_BASE, UBI_CONTRIBUTOR_BADGE } from "../badges/badgeTrees.js";
import { PROXY, SAFE, same, type Check } from "./ubiGoLive.js";

export { PROXY, SAFE };
export const METADATA_BASE = "https://blockslide.app/badges/metadata/";
export const PUBLIC_BADGES = "frontend/public/badges";
export const UBI_LIST_FILE = join(PUBLIC_BADGES, "lists", "ubi-contributors.json");

/** The badges read from the game (ids 1–7) and their rules, as BlockSlideBadges.isEligible applies them. */
export const GAME_BADGES: { id: bigint; name: string; rule: (tile: number, streak: bigint) => boolean }[] = [
  { id: 1n, name: "First game", rule: (tile) => tile > 0 },
  { id: 2n, name: "Reached 512", rule: (tile) => tile >= 512 },
  { id: 3n, name: "Reached 1024", rule: (tile) => tile >= 1024 },
  { id: 4n, name: "First 2048", rule: (tile) => tile >= 2048 },
  { id: 5n, name: "3-day streak", rule: (_, streak) => streak >= 3n },
  { id: 6n, name: "7-day streak", rule: (_, streak) => streak >= 7n },
  { id: 7n, name: "30-day streak", rule: (_, streak) => streak >= 30n },
];

/**
 * The reviewed build of BlockSlideBadges (solc 0.8.28, optimizer on, 200 runs: the production profile).
 * Creation code without constructor arguments; runtime code with its immutable (`game`) zeroed.
 */
export const REVIEWED_BADGES_BUILD = {
  creationKeccak: "0xa12466efc7dbe49e2376c3b60a82648366fb5a6a2e1a2233bb4ffc5bd272d5ed" as Hex,
  runtimeKeccakImmutablesZeroed: "0x06d2ca8ffa98c4cf8034faddb10672b081349111a4367fce12abdd7cee1d3fff" as Hex,
  runtimeBytes: 8_277,
};

/**
 * Players whose game state gives each rule both answers (read 9 Dec 2026, block 84,940,653: bestTile / streak).
 * The checks compare isEligible with the game's getters at one block, so later games don't break them.
 */
export const SAMPLE_PLAYERS: { label: string; address: Address }[] = [
  { label: "bestTile 2048", address: "0xc02BD526324E2A7630B4d0Bec1b59D1394A44BbB" },
  { label: "bestTile 1024, streak 3", address: "0x8271622d04D5B6180C53d697bB7194dA197Fbb2b" },
  { label: "bestTile 512, streak 3", address: "0xE80977C8C3EAf8280e8e78bb4fF6F31BaED7c21D" },
  { label: "bestTile 256, streak 2", address: "0x0092CEDcEDddf92f198476dFD023392fccCE2417" },
  { label: "never submitted a game", address: "0x014794D41f498a4B679D1E7111ee3E858afffe9B" },
  { label: "team wallet, reached a 9-day streak in Aug (since reset)", address: "0xcb6f72152DB12546b21ef0dD5F614Ca532531838" },
];

export const badgesAbi = parseAbi([
  "function owner() view returns (address)",
  "function game() view returns (address)",
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function uri(uint256) view returns (string)",
  "function contractURI() view returns (string)",
  "function isEligible(address,uint256) view returns (bool)",
  "function hasBadge(address,uint256) view returns (bool)",
  "function balanceOf(address,uint256) view returns (uint256)",
  "function raceRoot(uint32) view returns (bytes32)",
  "function raceLeaf(uint32,address) view returns (bytes32)",
  "function ubiContributorRoot() view returns (bytes32)",
  "function ubiContributorLeaf(address) view returns (bytes32)",
  "function claim(uint256)",
  "function claimRace(uint32,bytes32[])",
  "function claimUbiContributor(bytes32[])",
  "function setRaceRoot(uint32,bytes32)",
  "function setUbiContributorRoot(bytes32)",
  "function setMetadataBase(string)",
  "function safeTransferFrom(address,address,uint256,uint256,bytes)",
  "event BadgeClaimed(address indexed player, uint256 indexed badgeId)",
  "event RaceRootSet(uint32 indexed raceId, bytes32 root)",
  "event UbiContributorRootSet(bytes32 root)",
  "event MetadataBaseSet(string base)",
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
  "error AlreadyClaimed(uint256 badgeId)",
  "error NotEligible(uint256 badgeId)",
  "error RaceClosed(uint32 raceId)",
  "error UbiListClosed()",
  "error UnknownBadge(uint256 badgeId)",
  "error Soulbound()",
]);

export const gameStatsAbi = parseAbi([
  "function bestTile(address) view returns (uint32)",
  "function streakCount(address) view returns (uint256)",
]);

const ok = (name: string, pass: boolean, detail = ""): Check => ({ name, pass, detail });
const pad32 = (a: Address) => a.slice(2).toLowerCase().padStart(64, "0");

export const setRaceRootCalldata = (raceId: number, root: Hex) =>
  encodeFunctionData({ abi: badgesAbi, functionName: "setRaceRoot", args: [raceId, root] });

export const setUbiRootCalldata = (root: Hex) =>
  encodeFunctionData({ abi: badgesAbi, functionName: "setUbiContributorRoot", args: [root] });

export function checkBadgesLocalBuild(artifact: { bytecode: string; deployedBytecode: string }): Check[] {
  return [
    ok("local build: BlockSlideBadges creation code is the reviewed build", keccak256(artifact.bytecode as Hex) === REVIEWED_BADGES_BUILD.creationKeccak, keccak256(artifact.bytecode as Hex)),
    ok("local build: runtime code (immutable zeroed) is the reviewed build", keccak256(artifact.deployedBytecode as Hex) === REVIEWED_BADGES_BUILD.runtimeKeccakImmutablesZeroed, keccak256(artifact.deployedBytecode as Hex)),
  ];
}

/** A deployed BlockSlideBadges is the reviewed build, owned by the Safe, reading the Game2048 proxy. */
export async function checkBadgesDeployment(
  pc: PublicClient,
  badges: Address,
  artifact: { bytecode: string; deployedBytecode: string; immutableReferences?: Record<string, { start: number; length: number }[]> },
): Promise<Check[]> {
  const out = checkBadgesLocalBuild(artifact);
  const code = await pc.getCode({ address: badges });
  if (!code || code === "0x") return [...out, ok("the badges address has code", false, `no code at ${badges}`)];
  let zeroed = code.slice(2);
  const values = new Set<string>();
  for (const { start, length } of Object.values(artifact.immutableReferences ?? {}).flat()) {
    values.add(zeroed.slice(start * 2, (start + length) * 2));
    zeroed = zeroed.slice(0, start * 2) + "00".repeat(length) + zeroed.slice((start + length) * 2);
  }
  out.push(ok(
    "deployed code is the reviewed build; its only immutable is game = the Game2048 proxy",
    `0x${zeroed}` === artifact.deployedBytecode && values.size === 1 && values.has(pad32(PROXY)),
    `${(code.length - 2) / 2} bytes`,
  ));
  const read = <F extends "owner" | "game" | "name" | "symbol" | "contractURI">(functionName: F) =>
    pc.readContract({ address: badges, abi: badgesAbi, functionName });
  const [owner, game, name, symbol, contractUri, uri1, uri8, uri1004] = await Promise.all([
    read("owner"), read("game"), read("name"), read("symbol"), read("contractURI"),
    pc.readContract({ address: badges, abi: badgesAbi, functionName: "uri", args: [1n] }),
    pc.readContract({ address: badges, abi: badgesAbi, functionName: "uri", args: [8n] }),
    pc.readContract({ address: badges, abi: badgesAbi, functionName: "uri", args: [1004n] }),
  ]);
  out.push(ok("owner() is the team Safe", same(owner, SAFE), owner));
  out.push(ok("game() is the Game2048 proxy", same(game, PROXY), game));
  out.push(ok('name() "BlockSlide Badges", symbol() "BSBADGE"', name === "BlockSlide Badges" && symbol === "BSBADGE", `${name} / ${symbol}`));
  out.push(ok(
    "metadata: uri(1), uri(8), uri(1004) and contractURI() are under https://blockslide.app/badges/metadata/",
    uri1 === `${METADATA_BASE}1.json` && uri8 === `${METADATA_BASE}8.json` && uri1004 === `${METADATA_BASE}1004.json` && contractUri === `${METADATA_BASE}collection.json`,
    uri1,
  ));
  out.push(...(await checkEligibilityMatchesGame(pc, badges)));
  return out;
}

/** isEligible agrees with Game2048's own getters for every game badge and sample player (read at one block). */
export async function checkEligibilityMatchesGame(pc: PublicClient, badges: Address): Promise<Check[]> {
  const blockNumber = await pc.getBlockNumber();
  const out: Check[] = [];
  for (const p of SAMPLE_PLAYERS) {
    const [tile, streak, ...answers] = await Promise.all([
      pc.readContract({ address: PROXY, abi: gameStatsAbi, functionName: "bestTile", args: [p.address], blockNumber }),
      pc.readContract({ address: PROXY, abi: gameStatsAbi, functionName: "streakCount", args: [p.address], blockNumber }),
      ...GAME_BADGES.map((b) => pc.readContract({ address: badges, abi: badgesAbi, functionName: "isEligible", args: [p.address, b.id], blockNumber })),
    ]);
    const expected = GAME_BADGES.map((b) => b.rule(Number(tile), streak as bigint));
    out.push(ok(
      `isEligible matches Game2048 for ${p.label}`,
      expected.every((e, i) => answers[i] === e),
      `bestTile ${tile}, streak ${streak} → ids 1–7 ${answers.map((e) => (e ? "y" : "n")).join("")} (expected ${expected.map((e) => (e ? "y" : "n")).join("")})`,
    ));
  }
  return out;
}

export interface RaceFile { raceId: number; badgeId: number; title: string; root: Hex; proofs: Record<Address, Hex[]> }

export const raceFilePath = (raceId: number) => join(PUBLIC_BADGES, "races", `${raceId}.json`);

/** The race's published proof file, rebuilt from its own wallet list: refuses a file whose root or proofs don't match. */
export function readRaceFile(raceId: number): RaceFile {
  const path = raceFilePath(raceId);
  if (!existsSync(path)) throw new Error(`${path} doesn't exist: build it with scripts/badges/race-root.ts`);
  const file = JSON.parse(readFileSync(path, "utf8")) as RaceFile;
  const rebuilt = buildRaceTree(raceId, Object.keys(file.proofs));
  if (file.raceId !== raceId || file.badgeId !== RACE_BADGE_BASE + raceId) throw new Error(`${path} is for race ${file.raceId}, badge ${file.badgeId}`);
  if (file.root !== rebuilt.root) throw new Error(`${path}: root ${file.root} isn't the root of its own list (${rebuilt.root})`);
  for (const [w, proof] of Object.entries(rebuilt.proofs)) {
    if (JSON.stringify(file.proofs[getAddress(w)]) !== JSON.stringify(proof)) throw new Error(`${path}: the proof for ${w} doesn't match its list`);
  }
  return file;
}

/** After setRaceRoot: the chain holds the file's root, and every listed wallet can claim (or already has). */
export async function checkRaceOnChain(pc: PublicClient, badges: Address, file: RaceFile, { requireMetadata = true } = {}): Promise<Check[]> {
  const out: Check[] = [];
  const root = await pc.readContract({ address: badges, abi: badgesAbi, functionName: "raceRoot", args: [file.raceId] });
  out.push(ok(`raceRoot(${file.raceId}) on-chain is the published file's root`, root === file.root, root));
  if (requireMetadata) out.push(ok(`metadata file ${file.badgeId}.json is in the app`, existsSync(join(PUBLIC_BADGES, "metadata", `${file.badgeId}.json`))));
  for (const [wallet, proof] of Object.entries(file.proofs) as [Address, Hex[]][]) {
    let result = "claimable";
    let pass = true;
    if (await pc.readContract({ address: badges, abi: badgesAbi, functionName: "hasBadge", args: [wallet, BigInt(file.badgeId)] })) {
      result = "already claimed";
    } else {
      try {
        await pc.simulateContract({ address: badges, abi: badgesAbi, functionName: "claimRace", args: [file.raceId, proof], account: wallet });
      } catch (e) {
        pass = false;
        result = (e as { shortMessage?: string }).shortMessage ?? String(e).slice(0, 160);
      }
    }
    out.push(ok(`${wallet} can claim badge ${file.badgeId} with its published proof`, pass, result));
  }
  return out;
}

export interface UbiFile { badgeId: number; root: Hex; listedThroughBlock?: number; proofs: Record<Address, Hex[]> }

/** The published contributor proof file, rebuilt from its own wallet list: refuses a file whose root or proofs don't match. */
export function readUbiFile(): UbiFile {
  if (!existsSync(UBI_LIST_FILE)) throw new Error(`${UBI_LIST_FILE} doesn't exist: build it with scripts/badges/ubi-root.ts`);
  const file = JSON.parse(readFileSync(UBI_LIST_FILE, "utf8")) as UbiFile;
  const rebuilt = buildUbiTree(Object.keys(file.proofs));
  if (file.badgeId !== UBI_CONTRIBUTOR_BADGE) throw new Error(`${UBI_LIST_FILE} is for badge ${file.badgeId}, not ${UBI_CONTRIBUTOR_BADGE}`);
  if (file.root !== rebuilt.root) throw new Error(`${UBI_LIST_FILE}: root ${file.root} isn't the root of its own list (${rebuilt.root})`);
  for (const [w, proof] of Object.entries(rebuilt.proofs)) {
    if (JSON.stringify(file.proofs[getAddress(w)]) !== JSON.stringify(proof)) throw new Error(`${UBI_LIST_FILE}: the proof for ${w} doesn't match its list`);
  }
  return file;
}

/** After setUbiContributorRoot: the chain holds the file's root, and every listed wallet can claim (or already has). */
export async function checkUbiOnChain(pc: PublicClient, badges: Address, file: UbiFile): Promise<Check[]> {
  const out: Check[] = [];
  const root = await pc.readContract({ address: badges, abi: badgesAbi, functionName: "ubiContributorRoot" });
  out.push(ok("ubiContributorRoot() on-chain is the published file's root", root === file.root, root));
  out.push(ok("metadata file 8.json is in the app", existsSync(join(PUBLIC_BADGES, "metadata", "8.json"))));
  for (const [wallet, proof] of Object.entries(file.proofs) as [Address, Hex[]][]) {
    let result = "claimable";
    let pass = true;
    if (await pc.readContract({ address: badges, abi: badgesAbi, functionName: "hasBadge", args: [wallet, BigInt(UBI_CONTRIBUTOR_BADGE)] })) {
      result = "already claimed";
    } else {
      try {
        await pc.simulateContract({ address: badges, abi: badgesAbi, functionName: "claimUbiContributor", args: [proof], account: wallet });
      } catch (e) {
        pass = false;
        result = (e as { shortMessage?: string }).shortMessage ?? String(e).slice(0, 160);
      }
    }
    out.push(ok(`${wallet} can claim badge 8 with its published proof`, pass, result));
  }
  return out;
}

/**
 * The metadata wallets and explorers read is live: METADATA_BASE + <id>.json for ids 1–8 (and any race ids
 * given) and collection.json each answer 200 with JSON naming an image, and that image answers 200 as image/png.
 */
export async function checkMetadataServed(raceBadgeIds: number[] = []): Promise<Check[]> {
  const out: Check[] = [];
  for (const name of [...["1", "2", "3", "4", "5", "6", "7", "8"], ...raceBadgeIds.map(String), "collection"]) {
    const url = `${METADATA_BASE}${name}.json`;
    let pass = false;
    let detail = "";
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !type.includes("json")) {
        detail = `${res.status} ${type}`;
      } else {
        const meta = (await res.json()) as { name?: string; image?: string };
        const img = meta.image ? await fetch(meta.image, { signal: AbortSignal.timeout(20_000) }) : null;
        const imgType = img?.headers.get("content-type") ?? "";
        pass = !!meta.name && !!img?.ok && imgType.startsWith("image/png");
        detail = `${meta.name ?? "no name"} → ${meta.image ?? "no image"} ${img?.status ?? ""} ${imgType}`;
      }
    } catch (e) {
      detail = (e as Error).message;
    }
    out.push(ok(`metadata ${name}.json is served, with a PNG image`, pass, detail));
  }
  return out;
}
