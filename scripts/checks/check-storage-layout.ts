/**
 * Storage-layout check for the V9 upgrade (Undo consumeUndo fix + XP to G$ conversion; docs/design/XP_CONVERSION.md).
 *
 *   npx hardhat build --build-profile production
 *   npx hardhat run --build-profile production scripts/checks/check-storage-layout.ts
 *
 * The baseline is the LIVE implementation, never an old source. The script first reads the implementation's
 * runtime code from the chain (read-only, `eth_getCode`) and checks that the baseline source (BASE, default
 * origin/master, the V8 source) compiles to that code, ignoring the metadata tail and the immutable slots.
 * Only then does it compare the new build's storage layout with the baseline's: every existing variable keeps
 * its slot, offset and type, and exactly the variables in APPENDED follow, starting at slot 68.
 *
 * Reads nothing it can't re-derive, and sends nothing on-chain. Exits non-zero on any difference.
 */
import hre from "hardhat";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, http, keccak256, type Hex } from "viem";

export const LIVE_IMPLEMENTATION = "0x7a28DA31DedC9e3590E644a34BD7935Ed7a50c84" as const; // V8, on-chain since the upgrade
export const PROXY = "0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6" as const;
const RPC = process.env.CELO_RPC_URL ?? "https://forno.celo.org";
const BASE = process.env.BASE ?? "origin/master";
const SOURCE = "project/contracts/Game2048.sol";
const LAST_BASELINE_SLOT = 67; // dailyRewardsClaimedAmount, the last V8 variable
const LIVE_OPTIMIZER_RUNS = 200; // the optimizer runs the live V8 implementation was compiled with

/** The slots the upgrade appends, in order. Nothing else may be added or moved. */
export const APPENDED: { label: string; slot: number; type: string }[] = [
  { label: "spendableXp", slot: 68, type: "mapping(address => uint256)" },
  { label: "weeklyPool", slot: 69, type: "uint256" },
  { label: "maxRatePerXp", slot: 70, type: "uint256" },
  { label: "minConversionXp", slot: 71, type: "uint256" },
  { label: "weeklyCapXp", slot: 72, type: "uint256" },
  { label: "conversionReserved", slot: 73, type: "uint256" },
  { label: "conversionWeeks", slot: 74, type: "mapping(uint256 => struct Game2048.ConversionWeek)" },
  { label: "convertedXp", slot: 75, type: "mapping(uint256 => mapping(address => uint256))" },
  { label: "personConvertedXp", slot: 76, type: "mapping(uint256 => mapping(address => uint256))" },
];

type Entry = { label: string; slot: string; offset: number; type: string };
type TypeInfo = { label: string; encoding: string; numberOfBytes: string; key?: string; value?: string; base?: string; members?: Entry[] };
type Layout = { storage: Entry[]; types: Record<string, TypeInfo> };
type Compiled = { layout: Layout; runtime: Hex; immutables: Record<string, { start: number; length: number }[]> };

function solcBinary(): string {
  const root = join(homedir(), process.platform === "darwin" ? "Library/Caches" : ".cache", "hardhat-nodejs", "compilers-v3");
  for (const dir of existsSync(root) ? readdirSync(root) : []) {
    const found = (readdirSync(join(root, dir)) as string[]).find((f) => /^solc-.*v0\.8\.28\+commit\.7893614a$/.test(f));
    if (found) return join(root, dir, found);
  }
  throw new Error(`solc 0.8.28 not found under ${root}: run \`npx hardhat build --build-profile production\` first`);
}

function compile(input: Record<string, unknown>): Compiled {
  const out = JSON.parse(execFileSync(solcBinary(), ["--standard-json"], { input: JSON.stringify(input), maxBuffer: 512 * 1024 * 1024 }).toString());
  const errors = (out.errors ?? []).filter((e: { severity: string }) => e.severity === "error");
  if (errors.length) throw new Error(errors.map((e: { formattedMessage: string }) => e.formattedMessage).join("\n"));
  const c = out.contracts[SOURCE].Game2048;
  return {
    layout: c.storageLayout as Layout,
    runtime: `0x${c.evm.deployedBytecode.object}` as Hex,
    immutables: c.evm.deployedBytecode.immutableReferences ?? {},
  };
}

/** Runtime code equal to `live` except for the metadata tail and the immutable slots. */
function sameRuntime(built: Hex, live: Hex, immutables: Compiled["immutables"]): { ok: boolean; diffs: number; immutableBytes: number } {
  const strip = (h: string) => { const hex = h.slice(2).toLowerCase(); const n = parseInt(hex.slice(-4), 16); return hex.slice(0, hex.length - (n + 1) * 2); };
  const a = strip(built), b = strip(live);
  if (a.length !== b.length) return { ok: false, diffs: -1, immutableBytes: 0 };
  const masked = new Set<number>();
  for (const { start, length } of Object.values(immutables).flat()) for (let i = start; i < start + length; i++) masked.add(i);
  let diffs = 0, immutableBytes = 0;
  for (let i = 0; i < a.length / 2; i++) {
    if (a.slice(i * 2, i * 2 + 2) === b.slice(i * 2, i * 2 + 2)) continue;
    if (masked.has(i)) immutableBytes++; else diffs++;
  }
  return { ok: diffs === 0, diffs, immutableBytes };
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

const results: { ok: boolean; what: string; detail?: string }[] = [];
const check = (ok: boolean, what: string, detail?: string) => results.push({ ok, what, detail });

// 1. The chain: the live implementation's runtime code.
const client = createPublicClient({ transport: http(RPC) });
const liveCode = (await client.getCode({ address: LIVE_IMPLEMENTATION })) ?? "0x";
check(liveCode.length > 2, `live implementation ${LIVE_IMPLEMENTATION} has code`, `${(liveCode.length - 2) / 2} bytes`);

// 2. Our build of the production artifact, and the baseline source (what the live code was built from).
const artifact = await hre.artifacts.readArtifact("Game2048") as unknown as { buildInfoId: string; deployedBytecode: Hex };
const buildInfo = JSON.parse(readFileSync(join("artifacts", "build-info", `${artifact.buildInfoId}.json`), "utf8"));
const input = buildInfo.input;
input.settings.outputSelection = { [SOURCE]: { Game2048: ["storageLayout", "evm.deployedBytecode.object", "evm.deployedBytecode.immutableReferences"] } };

const built = compile(input);
const baseSource = execFileSync("git", ["show", `${BASE}:contracts/Game2048.sol`]).toString();
// The live V8 code was compiled with 200 optimizer runs. The new build may use other settings (V9 uses 100 to fit
// the 24 KB limit), so the baseline is always compiled at the live settings, not at the production build's.
const baselineInput = { ...input, settings: { ...input.settings, optimizer: { ...input.settings.optimizer, enabled: true, runs: LIVE_OPTIMIZER_RUNS } } };
const baseline = compile({ ...baselineInput, sources: { ...input.sources, [SOURCE]: { content: baseSource } } });

const liveMatch = sameRuntime(baseline.runtime, liveCode, baseline.immutables);
check(liveMatch.ok, `${BASE}:contracts/Game2048.sol compiles to the live implementation's runtime code (metadata and immutables excluded)`,
  `${liveMatch.diffs} differing bytes, ${liveMatch.immutableBytes} immutable bytes`);
check(keccak256(built.runtime) === keccak256(artifact.deployedBytecode), "the recompiled input is the production build of Game2048");

// 3. Layouts: baseline (= live) against the new build.
const before = flatten(baseline.layout);
const after = flatten(built.layout);
const lastLive = Math.max(...before.map((e) => e.slot));
check(lastLive === LAST_BASELINE_SLOT && before[before.length - 1].label === "dailyRewardsClaimedAmount",
  `the live layout ends with dailyRewardsClaimedAmount in slot ${LAST_BASELINE_SLOT}`, `last slot ${lastLive}`);
for (const [i, b] of before.entries()) {
  const a = after[i];
  check(!!a && a.label === b.label && a.slot === b.slot && a.offset === b.offset && a.type === b.type,
    `slot ${b.slot}${b.offset ? `+${b.offset}` : ""} ${b.label}: unchanged`, a ? (a.type === b.type ? b.shortType : `${b.type} → ${a.type}`) : "missing");
}
const added = after.slice(before.length);
check(added.length === APPENDED.length, `exactly ${APPENDED.length} variables appended`, added.map((e) => `${e.slot} ${e.label}`).join(", "));
for (const want of APPENDED) {
  const got = added.find((e) => e.label === want.label);
  check(!!got && got.slot === want.slot && got.offset === 0 && got.shortType === want.type,
    `slot ${want.slot} ${want.label}: appended`, got ? `${got.slot}+${got.offset} ${got.shortType}` : "missing");
}
const weekKey = Object.keys(built.layout.types).find((k) => built.layout.types[k].label === "struct Game2048.ConversionWeek");
const week = weekKey ? built.layout.types[weekKey] : undefined;
check(!!week && week.members!.map((m) => `${m.label}@${m.slot}`).join(",") === "pool@0,totalXp@1,ceiling@2,rate@3,closed@4",
  "ConversionWeek is { pool, totalXp, ceiling, rate, closed } in 5 slots", week?.members?.map((m) => `${m.label}@${m.slot}`).join(", "));

for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.what}${r.detail ? ` (${r.detail})` : ""}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\nSTORAGE LAYOUT FAILED: ${failed} of ${results.length}` : `\nSTORAGE LAYOUT MATCH: ${results.length} of ${results.length} checks passed (live slots 0–67 unchanged, 68–76 appended)`);
if (failed) process.exitCode = 1;
