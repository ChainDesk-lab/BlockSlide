/**
 * Builds a race's top-10 badge list: the Merkle root the Safe sets with setRaceRoot, the proof file the app
 * reads, and the badge's metadata. Reads and sends nothing on-chain.
 *
 *   RACE=4 LIST=<file.json> TITLE="Season 5 Leaderboard Race" npx hardhat run scripts/badges/race-root.ts
 *
 * LIST is a JSON array of wallet addresses (at most 10, no duplicates; order doesn't matter).
 * Writes:
 *   frontend/public/badges/races/<RACE>.json            root + each wallet's proof (served to the app)
 *   frontend/public/badges/metadata/<1000 + RACE>.json  the badge's ERC-1155 metadata
 * An existing proof file with a different root is only replaced with FORCE=1: once the Safe has set a root,
 * the published file must keep matching it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildRaceTree } from "./raceTree.js";

const SITE = "https://blockslide.app";
const PUBLIC = "frontend/public/badges";

const raceId = Number(process.env.RACE);
const listPath = process.env.LIST;
const title = (process.env.TITLE ?? "").trim();
if (!listPath) throw new Error("Set LIST to a JSON file with the race's top-10 wallet addresses");
if (!title) throw new Error('Set TITLE to the race name, e.g. TITLE="Season 5 Leaderboard Race"');

const list: unknown = JSON.parse(readFileSync(listPath, "utf8"));
if (!Array.isArray(list) || !list.every((w) => typeof w === "string")) throw new Error(`${listPath} must be a JSON array of addresses`);
const tree = buildRaceTree(raceId, list);

const proofFile = join(PUBLIC, "races", `${raceId}.json`);
if (existsSync(proofFile)) {
  const old = JSON.parse(readFileSync(proofFile, "utf8")) as { root?: string };
  if (old.root !== tree.root && process.env.FORCE !== "1") {
    throw new Error(`${proofFile} already has root ${old.root}; this list gives ${tree.root}. Set FORCE=1 only if the Safe hasn't set the old root, or will replace it.`);
  }
}
const write = (path: string, data: unknown) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
};
write(proofFile, { raceId, badgeId: tree.badgeId, title, root: tree.root, proofs: tree.proofs });
write(join(PUBLIC, "metadata", `${tree.badgeId}.json`), {
  name: `Race Top 10 · ${title}`,
  description: `Finished in the top 10 of the BlockSlide ${title}. Soulbound: it can't be transferred.`,
  image: `${SITE}/badges/img/race-top-10.svg`,
  external_url: SITE,
  attributes: [
    { trait_type: "Badge", value: "Race Top 10" },
    { trait_type: "Race", value: title },
    { trait_type: "Race id", value: raceId },
    { trait_type: "Soulbound", value: "Yes" },
  ],
});

console.log(`Race ${raceId} (${title}): ${Object.keys(tree.proofs).length} wallets, badge id ${tree.badgeId}`);
console.log(`root ${tree.root}`);
console.log(`wrote ${proofFile} and ${join(PUBLIC, "metadata", `${tree.badgeId}.json`)}`);
console.log("Next: the Safe sets this root (scripts/release/make-badges-safe-batch.ts ACTION=set-race-root).");
