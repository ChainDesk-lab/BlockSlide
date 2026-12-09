/**
 * Builds a race's top-10 badge list: the Merkle root the Safe sets with setRaceRoot, the proof file the app
 * reads, and the badge's metadata. Reads and sends nothing on-chain.
 *
 *   RACE=4 LIST=release/badges/race-4-list.json npx hardhat run scripts/badges/race-root.ts
 *
 * LIST is the reviewed list from frontend/scripts/badge-lists.ts (its title is used), or a plain JSON array
 * of wallet addresses with TITLE set. At most 10 wallets, no duplicates; order doesn't matter.
 * Writes:
 *   frontend/public/badges/races/<RACE>.json            root + each wallet's proof (served to the app)
 *   frontend/public/badges/metadata/<1000 + RACE>.json  the badge's ERC-1155 metadata
 * An existing proof file with a different root is only replaced with FORCE=1: once the Safe has set a root,
 * the published file must keep matching it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildRaceTree } from "./badgeTrees.js";
import { readListFile } from "./listFile.js";

const SITE = "https://blockslide.app";
const PUBLIC = "frontend/public/badges";

const raceId = Number(process.env.RACE);
const listPath = process.env.LIST;
if (!listPath) throw new Error("Set LIST to the reviewed race list (release/badges/race-<id>-list.json)");
const list = readListFile(listPath, "race");
if (list.raceId !== undefined && list.raceId !== raceId) throw new Error(`${listPath} is the list for race ${list.raceId}, not race ${raceId}`);
const title = (process.env.TITLE ?? list.title ?? "").trim();
if (!title) throw new Error('Set TITLE to the race name, e.g. TITLE="Season 5 Leaderboard Race"');
const tree = buildRaceTree(raceId, list.wallets);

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
  image: `${SITE}/badges/img/race-top-10.png`,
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
