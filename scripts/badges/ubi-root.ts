/**
 * Builds the First UBI contribution list: the Merkle root the Safe sets with setUbiContributorRoot and the
 * proof file the app reads. Reads and sends nothing on-chain.
 *
 *   LIST=release/badges/ubi-contributors-list.json npx hardhat run scripts/badges/ubi-root.ts
 *
 * LIST is the reviewed list from frontend/scripts/badge-lists.ts (LIST_KIND=ubi), or a plain JSON array of
 * wallet addresses. Writes frontend/public/badges/lists/ubi-contributors.json (root + each wallet's proof).
 *
 * The list only grows: contributions can't be undone, so a new list must keep every wallet of the
 * published one. A list that drops a wallet is refused unless FORCE=1 (for a wrong entry the Safe hasn't
 * set yet). A list with the same wallets as the published one writes nothing: that week's round is skipped
 * (no PR, no Safe transaction). The badge's metadata (8.json) is static and already in the app.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAddress } from "viem";
import { buildUbiTree } from "./badgeTrees.js";
import { readListFile } from "./listFile.js";

export const UBI_LIST_FILE = "frontend/public/badges/lists/ubi-contributors.json";

const listPath = process.env.LIST;
if (!listPath) throw new Error("Set LIST to the reviewed contributor list (release/badges/ubi-contributors-list.json)");
const list = readListFile(listPath, "ubi");
const tree = buildUbiTree(list.wallets);

let added = Object.keys(tree.proofs).length;
if (existsSync(UBI_LIST_FILE)) {
  const old = JSON.parse(readFileSync(UBI_LIST_FILE, "utf8")) as { root?: string; proofs?: Record<string, unknown> };
  const oldWallets = Object.keys(old.proofs ?? {}).map((w) => getAddress(w));
  const dropped = oldWallets.filter((w) => !(w in tree.proofs));
  if (dropped.length > 0 && process.env.FORCE !== "1") {
    throw new Error(`This list drops ${dropped.length} wallet(s) of the published one (${dropped.join(", ")}). Set FORCE=1 only if the Safe never set a root that includes them.`);
  }
  added = Object.keys(tree.proofs).length - (oldWallets.length - dropped.length);
  if (added === 0 && dropped.length === 0 && old.root === tree.root) {
    console.log(`First UBI contribution: no new wallets since the published list (${oldWallets.length} wallets, root ${tree.root}).`);
    console.log("Nothing written. Skip this round: no PR and no Safe transaction.");
    process.exit(0);
  }
}
mkdirSync(dirname(UBI_LIST_FILE), { recursive: true });
writeFileSync(UBI_LIST_FILE, `${JSON.stringify({
  badgeId: tree.badgeId,
  root: tree.root,
  ...(list.toBlock !== undefined ? { listedThroughBlock: list.toBlock } : {}),
  proofs: tree.proofs,
}, null, 2)}\n`);

console.log(`First UBI contribution: ${Object.keys(tree.proofs).length} wallets (${added} new), badge id ${tree.badgeId}`);
console.log(`root ${tree.root}`);
console.log(`wrote ${join(UBI_LIST_FILE)}`);
console.log("Next: the Safe sets this root (scripts/release/make-badges-safe-batch.ts ACTION=set-ubi-root).");
