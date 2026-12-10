/**
 * Storage-layout check for the XP conversion upgrade (docs/design/XP_CONVERSION.md): the new Game2048 keeps
 * every variable of the live implementation in the same slot, at the same offset, with the same type, and
 * only appends the conversion state after it.
 *
 *   npx hardhat build --build-profile production
 *   npx hardhat run --build-profile production scripts/checks/check-storage-layout.ts
 *
 * How: it takes the exact compiler input of the production build of Game2048 (artifacts/build-info) and asks
 * the same solc for the storage layout twice: once as built, and once with contracts/Game2048.sol replaced by
 * the live source (BASE, default origin/master). Before trusting the live source it checks that this source
 * compiles to the live implementation's reviewed runtime code (ubiGoLive.ts REVIEWED_BUILD, the UBI v3 build
 * the proxy runs since 9 Dec 2026). Reads and sends nothing on-chain. Exits non-zero on any difference.
 */
import hre from "hardhat";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { keccak256, type Hex } from "viem";
import { REVIEWED_BUILD } from "../release/ubiGoLive.js";

const BASE = process.env.BASE ?? "origin/master";
const SOURCE = "project/contracts/Game2048.sol";

/** The slots the upgrade appends, in order. Nothing else may be added or moved. */
export const APPENDED: { label: string; slot: number; type: string }[] = [
  { label: "spendableXp", slot: 54, type: "mapping(address => uint256)" },
  { label: "weeklyPool", slot: 55, type: "uint256" },
  { label: "maxRatePerXp", slot: 56, type: "uint256" },
  { label: "minConversionXp", slot: 57, type: "uint256" },
  { label: "weeklyCapXp", slot: 58, type: "uint256" },
  { label: "conversionReserved", slot: 59, type: "uint256" },
  { label: "conversionWeeks", slot: 60, type: "mapping(uint256 => struct Game2048.ConversionWeek)" },
  { label: "convertedXp", slot: 61, type: "mapping(uint256 => mapping(address => uint256))" },
  { label: "personConvertedXp", slot: 62, type: "mapping(uint256 => mapping(address => uint256))" },
];

type Entry = { label: string; slot: string; offset: number; type: string };
type TypeInfo = { label: string; encoding: string; numberOfBytes: string; key?: string; value?: string; base?: string; members?: Entry[] };
type Layout = { storage: Entry[]; types: Record<string, TypeInfo> };

function solcBinary(): string {
  const root = join(homedir(), process.platform === "darwin" ? "Library/Caches" : ".cache", "hardhat-nodejs", "compilers-v3");
  for (const dir of existsSync(root) ? readdirSync(root) : []) {
    const found = (readdirSync(join(root, dir)) as string[]).find((f) => /^solc-.*v0\.8\.28\+commit\.7893614a$/.test(f));
    if (found) return join(root, dir, found);
  }
  throw new Error(`solc 0.8.28 not found under ${root}: run \`npx hardhat build --build-profile production\` first`);
}

function compile(input: Record<string, unknown>): { layout: Layout; runtime: Hex } {
  const out = JSON.parse(execFileSync(solcBinary(), ["--standard-json"], { input: JSON.stringify(input), maxBuffer: 512 * 1024 * 1024 }).toString());
  const errors = (out.errors ?? []).filter((e: { severity: string }) => e.severity === "error");
  if (errors.length) throw new Error(errors.map((e: { formattedMessage: string }) => e.formattedMessage).join("\n"));
  const c = out.contracts[SOURCE].Game2048;
  return { layout: c.storageLayout as Layout, runtime: `0x${c.evm.deployedBytecode.object}` as Hex };
}

/** A type, described without the AST ids solc puts in type keys, so the same type compares equal across sources. */
function describe(types: Record<string, TypeInfo>, key: string): string {
  const t = types[key];
  if (!t) return key;
  if (t.encoding === "mapping") return `mapping(${describe(types, t.key!)} => ${describe(types, t.value!)})`;
  if (t.members) return `${t.label}{${t.members.map((m) => `${m.label}@${m.slot}+${m.offset}:${describe(types, m.type)}`).join(",")}}[${t.numberOfBytes}]`;
  if (t.base) return `${t.label}<${describe(types, t.base)}>[${t.numberOfBytes}]`;
  return `${t.label}[${t.numberOfBytes}]`;
}
const flatten = (l: Layout) => l.storage.map((e) => ({ label: e.label, slot: Number(e.slot), offset: e.offset, type: describe(l.types, e.type), shortType: l.types[e.type]?.label ?? e.type }));

const artifact = await hre.artifacts.readArtifact("Game2048") as unknown as { buildInfoId: string; deployedBytecode: Hex };
const buildInfo = JSON.parse(readFileSync(join("artifacts", "build-info", `${artifact.buildInfoId}.json`), "utf8"));
const input = buildInfo.input;
input.settings.outputSelection = { [SOURCE]: { Game2048: ["storageLayout", "evm.deployedBytecode.object"] } };

const built = compile(input);
const liveSource = execFileSync("git", ["show", `${BASE}:contracts/Game2048.sol`]).toString();
const live = compile({ ...input, sources: { ...input.sources, [SOURCE]: { content: liveSource } } });

const results: { ok: boolean; what: string; detail?: string }[] = [];
const check = (ok: boolean, what: string, detail?: string) => results.push({ ok, what, detail });

check(keccak256(built.runtime) === keccak256(artifact.deployedBytecode), "the recompiled input is the production build of Game2048 (same runtime code)");
check(keccak256(live.runtime) === REVIEWED_BUILD.runtimeKeccakImmutablesZeroed,
  `${BASE}:contracts/Game2048.sol compiles to the live implementation's reviewed runtime code`, keccak256(live.runtime));

const before = flatten(live.layout);
const after = flatten(built.layout);
for (const [i, b] of before.entries()) {
  const a = after[i];
  check(!!a && a.label === b.label && a.slot === b.slot && a.offset === b.offset && a.type === b.type,
    `slot ${b.slot}${b.offset ? `+${b.offset}` : ""} ${b.label}: unchanged`, a ? (a.type === b.type ? b.shortType : `${b.type} → ${a.type}`) : "missing");
}
const lastLive = Math.max(...before.map((e) => e.slot));
check(lastLive === 53 && before[before.length - 1].label === "cosmeticsOwned", "the live layout ends with cosmeticsOwned in slot 53", `last slot ${lastLive}`);
const added = after.slice(before.length);
check(added.length === APPENDED.length, `exactly ${APPENDED.length} variables appended`, added.map((e) => `${e.slot} ${e.label}`).join(", "));
for (const want of APPENDED) {
  const got = added.find((e) => e.label === want.label);
  check(!!got && got.slot === want.slot && got.offset === 0 && got.shortType === want.type, `slot ${want.slot} ${want.label}: appended as ${want.type}`, got ? `${got.slot}+${got.offset} ${got.shortType}` : "missing");
}
const week = built.layout.types[Object.keys(built.layout.types).find((k) => built.layout.types[k].label === "struct Game2048.ConversionWeek")!];
check(!!week && week.members!.map((m) => `${m.label}@${m.slot}`).join(",") === "pool@0,totalXp@1,ceiling@2,rate@3,closed@4",
  "ConversionWeek is { pool, totalXp, ceiling, rate, closed } in 5 slots", week?.members?.map((m) => `${m.label}@${m.slot}`).join(", "));

for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.what}${r.detail ? ` (${r.detail})` : ""}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\nSTORAGE LAYOUT FAILED: ${failed} of ${results.length}` : `\nSTORAGE LAYOUT MATCH: ${results.length} of ${results.length} checks passed (live slots 0–53 unchanged, 54–62 appended)`);
if (failed) process.exitCode = 1;
