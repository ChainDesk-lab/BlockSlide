/**
 * Feature parity on a fork of Celo mainnet: every player-facing feature behaves the same on the XP conversion
 * implementation as on the live UBI v3 implementation, apart from the two intended changes.
 *
 * From one fork snapshot, the same script of real calls runs three times:
 *   A. on the live UBI v3 implementation, as it is now;
 *   B. after the Safe's upgradeToAndCall(new implementation) (conversion still off: the state between the
 *      runbook's upgrade and parameter transactions);
 *   C. after the upgrade and the Safe's setConversionParams with the approved values (conversion on).
 * Every call has the same fixed block timestamp in every run, so streaks, sessions, boosts and G$ streams line
 * up. Each step is compared (success or the same revert, the game's events, the G$ transfers, the 5% UBI
 * contribution), then every per-player field, the leaderboard, usernames, cosmetics, prices and G$ balances.
 *
 * The only differences allowed:
 *   1. B and C emit SpendableXpCredited after each scored game, for exactly that game's XP before any boost;
 *   2. consumeUndo by someone other than the player reverts NotPlayer() in B and C. In A a third party can burn
 *      another player's paid credits, so A's "R burns one of Soso's credits" succeeds and Soso ends A with one
 *      credit fewer than in B and C.
 * C is also compared with B: they must be identical (setting the parameters changes nothing until someone converts).
 *
 *   CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat run --build-profile production scripts/checks/feature-parity-xp-conversion.ts
 *
 * Nothing is broadcast to mainnet. Read-only against the RPC; everything else happens on the fork.
 */
import { network } from "hardhat";
import { readFileSync } from "node:fs";
import { createPublicClient, decodeEventLog, getAddress, http, keccak256, toEventSelector, toHex, type Abi, type Address, type TransactionReceipt } from "viem";
import { APPROVED, G_DOLLAR, IDENTITY, IMPL_SLOT, PREVIOUS_IMPL, PROXY, SAFE, UBI_SCHEME, erc20Abi, setParamsCalldata } from "../release/xpConversionGoLive.js";

const FORK_URL = process.env.CELO_FORK_URL;
if (!FORK_URL) throw new Error("Set CELO_FORK_URL to an archive RPC, e.g. https://rpc.ankr.com/celo");
const artifact = JSON.parse(readFileSync("artifacts/contracts/Game2048.sol/Game2048.json", "utf8"));
const abi = artifact.abi as Abi;
const SPENDABLE_TOPIC = toEventSelector("SpendableXpCredited(address,uint256,uint256)");
const forkBlock = BigInt(process.env.FORK_BLOCK ?? await createPublicClient({ transport: http(FORK_URL) }).getBlockNumber());
const { viem, networkHelpers } = await network.create({ network: "hardhatOp", override: { chainId: 42220, forking: { url: FORK_URL, blockNumber: Number(forkBlock) } } });
const pc = await viem.getPublicClient();
const forkTime = Number((await pc.getBlock({ blockNumber: forkBlock })).timestamp);
const same = (a: string, b: string) => getAddress(a) === getAddress(b);
const read = (fn: string, args: unknown[] = []) => pc.readContract({ address: PROXY, abi, functionName: fn, args } as never) as Promise<unknown>;
const gBal = (a: Address) => pc.readContract({ address: G_DOLLAR, abi: erc20Abi, functionName: "balanceOf", args: [a] }) as Promise<bigint>;
const isVerified = (a: Address) => pc.readContract({ address: IDENTITY, abi: [{ type: "function", name: "isWhitelisted", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "bool" }] }], functionName: "isWhitelisted", args: [a] }) as Promise<boolean>;
const implAt = async () => getAddress(`0x${(await pc.getStorageAt({ address: PROXY, slot: IMPL_SLOT }))!.slice(26)}`);
if (!same(await implAt(), PREVIOUS_IMPL)) throw new Error(`The proxy doesn't run UBI v3 (${PREVIOUS_IMPL}) at block ${forkBlock}`);

// ── Accounts ─────────────────────────────────────────────────────────────────────
const CANDIDATES: Address[] = [
  "0x2fafe199cfc0c0c45571b2cfe1fa03a0a28f58b5", "0x63e6fdaac972c950b25816fd92c99cbf115688ae", "0x95739c851b97f0b3e501635746ef407191b67fec",
  "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4", "0xf0cee28c693e945129fdb2c32c90ac567aa4f781", "0xd8bc8bd910e2d0b260e34bd9cd0870a80e53d247",
].map((a) => getAddress(a));
let found: Address | null = null;
for (const a of CANDIDATES) {
  const claimed = Number(await read("claimedMilestones", [a]));
  if ((await isVerified(a)) && claimed < 15 && (await gBal(a)) >= 7_000n * 10n ** 18n && !(await read("getCosmeticsOwned", [a, [1n]]) as boolean[])[0]) { found = a; break; }
}
if (!found) throw new Error("no verified candidate with an unclaimed milestone, 7,000 G$ and cosmetic #1 not owned");
const M: Address = found;
const U = getAddress("0x00000000000000000000000000000000C0FFEE01"); // fresh, unverified
const R = getAddress("0x00000000000000000000000000000000C0FFEE02"); // fresh, unverified
const SOSO = getAddress("0xcb6f72152DB12546b21ef0dD5F614Ca532531838"); // a real player with paid undo credits
const PLAYERS = [M, U, R, SOSO, getAddress("0xd8bc8bd910e2d0b260e34bd9cd0870a80e53d247")];
const sosoCredits = (await read("undoCredits", [SOSO])) as bigint;
if (sosoCredits < 2n) throw new Error(`Soso needs 2 undo credits for this script, has ${sosoCredits}`);
console.log(`Fork of Celo mainnet at block ${forkBlock} (${new Date(forkTime * 1000).toISOString()}); main player ${M} (verified, milestones ${await read("claimedMilestones", [M])}); Soso holds ${sosoCredits} undo credits`);

for (const a of [M, U, R, SOSO, SAFE]) {
  await networkHelpers.impersonateAccount(a);
  if ((await pc.getBalance({ address: a })) < 2n * 10n ** 18n) await networkHelpers.setBalance(a, 2n * 10n ** 18n);
}
const wallet = async (a: Address) => viem.getWalletClient(a);

// ── The script of calls (fixed timestamps) ─────────────────────────────────────────
const T0 = forkTime + 6 * 3600;
const DAY = 86_400;
const seed = (n: number) => keccak256(toHex(`xp-parity-seed-${n}`));
type Step = { name: string; from: Address; at: number; fn: string; args: unknown[]; purchase?: bigint; xp?: bigint; undoFix?: "burns" | "none" };
const prices = { shield: await read("shieldPrice") as bigint, b2: await read("boost2xPrice") as bigint, undo: await read("undoPrice") as bigint, c1: ((await read("getCosmeticItem", [1n])) as { price: bigint }).price };
const steps: Step[] = [
  { name: "M starts a session", from: M, at: T0, fn: "startSession", args: [keccak256(seed(1))] },
  { name: "M submits 2048 with a 7-move combo (XP x5, streak, milestone rewards, leaderboard)", from: M, at: T0 + 600, fn: "submitScore", args: [20_000n, 2048, 900n, seed(1), 7n], xp: 10_000n },
  { name: "M buys a streak shield", from: M, at: T0 + 700, fn: "buyStreakShield", args: [], purchase: prices.shield },
  { name: "M buys a 2x XP boost", from: M, at: T0 + 800, fn: "buyXpBoost", args: [2], purchase: prices.b2 },
  { name: "M starts a second session", from: M, at: T0 + 900, fn: "startSession", args: [keccak256(seed(2))] },
  { name: "M submits 512 under the 2x boost (spendable XP is before the boost)", from: M, at: T0 + 1_200, fn: "submitScore", args: [5_000n, 512, 300n, seed(2), 2n], xp: 500n },
  { name: "M buys 3 undo moves", from: M, at: T0 + 1_300, fn: "buyUndoMove", args: [3n], purchase: prices.undo * 3n },
  { name: "M uses one of M's own undo credits", from: M, at: T0 + 1_400, fn: "consumeUndo", args: [M] },
  { name: "M buys cosmetic #1", from: M, at: T0 + 1_500, fn: "buyCosmetic", args: [1n], purchase: prices.c1 },
  { name: "M buys cosmetic #99 (not in the catalog)", from: M, at: T0 + 1_650, fn: "buyCosmetic", args: [99n] },
  { name: "M buys 0 undo moves", from: M, at: T0 + 1_660, fn: "buyUndoMove", args: [0n] },
  { name: "M submits with no session", from: M, at: T0 + 1_700, fn: "submitScore", args: [1n, 2, 1n, seed(9), 0n] },
  { name: "M starts a session 3 days later (missed days: shield or reset)", from: M, at: T0 + 3 * DAY, fn: "startSession", args: [keccak256(seed(3))] },
  { name: "M submits with the wrong seed", from: M, at: T0 + 3 * DAY + 100, fn: "submitScore", args: [3_000n, 256, 200n, seed(4), 1n] },
  { name: "M submits 4096 with the right seed (streak after missed days, boost expired)", from: M, at: T0 + 3 * DAY + 200, fn: "submitScore", args: [30_000n, 4096, 1_200n, seed(3), 4n], xp: 3_000n },
  { name: "unverified U starts a session", from: U, at: T0 + 3 * DAY + 300, fn: "startSession", args: [keccak256(seed(5))] },
  { name: "unverified U submits 2048 (XP and spendable XP, no G$ reward)", from: U, at: T0 + 3 * DAY + 600, fn: "submitScore", args: [18_000n, 2048, 800n, seed(5), 3n], xp: 1_800n },
  { name: "U starts another session", from: U, at: T0 + 3 * DAY + 700, fn: "startSession", args: [keccak256(seed(6))] },
  { name: "U starts again while active", from: U, at: T0 + 3 * DAY + 800, fn: "startSession", args: [keccak256(seed(7))] },
  { name: "R expires U's session too early", from: R, at: T0 + 3 * DAY + 900, fn: "expireSession", args: [U] },
  { name: "R expires U's session after 2 hours", from: R, at: T0 + 3 * DAY + 700 + 7_201, fn: "expireSession", args: [U] },
  { name: "U submits for the expired session", from: U, at: T0 + 3 * DAY + 700 + 7_300, fn: "submitScore", args: [1_000n, 128, 50n, seed(6), 0n] },
  { name: "R registers M as referrer", from: R, at: T0 + 4 * DAY, fn: "registerReferrer", args: [M] },
  { name: "R registers a referrer again", from: R, at: T0 + 4 * DAY + 10, fn: "registerReferrer", args: [U] },
  { name: "R sets a username", from: R, at: T0 + 4 * DAY + 30, fn: "setUsername", args: ["xp_parity_10dec"] },
  { name: "U takes the same name in other case", from: U, at: T0 + 4 * DAY + 40, fn: "setUsername", args: ["XP_PARITY_10DEC"] },
  { name: "Soso uses one of Soso's own undo credits", from: SOSO, at: T0 + 4 * DAY + 60, fn: "consumeUndo", args: [SOSO] },
  { name: "R burns one of Soso's undo credits (third party: the consumeUndo fix)", from: R, at: T0 + 4 * DAY + 65, fn: "consumeUndo", args: [SOSO], undoFix: "burns" },
  { name: "R spends U's undo, which U doesn't have (third party, no credits)", from: R, at: T0 + 4 * DAY + 68, fn: "consumeUndo", args: [U], undoFix: "none" },
  { name: "U uses an undo it doesn't have", from: U, at: T0 + 4 * DAY + 70, fn: "consumeUndo", args: [U] },
  { name: "U buys a shield without G$", from: U, at: T0 + 4 * DAY + 80, fn: "buyStreakShield", args: [] },
  { name: "M buys an invalid boost (3x)", from: M, at: T0 + 4 * DAY + 90, fn: "buyXpBoost", args: [3] },
  { name: "M starts a session 5 days later", from: M, at: T0 + 5 * DAY, fn: "startSession", args: [keccak256(seed(8))] },
  { name: "M submits 256 (milestone already claimed)", from: M, at: T0 + 5 * DAY + 300, fn: "submitScore", args: [2_500n, 256, 150n, seed(8), 5n], xp: 1_250n },
];
const approveTotal = steps.reduce((n, s) => n + (s.purchase ?? 0n), 0n);

type Obs = { status: string; events: string[]; transfers: string[]; spendable: { player: Address; amount: bigint }[] };
async function runScript(label: string): Promise<{ obs: Obs[]; state: Record<string, unknown> }> {
  const obs: Obs[] = [];
  await networkHelpers.time.setNextBlockTimestamp(T0 - 60);
  await (await wallet(M)).writeContract({ address: G_DOLLAR, abi: erc20Abi, functionName: "approve", args: [PROXY, approveTotal], account: M, chain: undefined } as never);
  for (const s of steps) {
    await networkHelpers.time.setNextBlockTimestamp(s.at);
    let receipt: TransactionReceipt | null = null, status = "ok";
    try {
      const hash = await (await wallet(s.from)).writeContract({ address: PROXY, abi, functionName: s.fn, args: s.args, account: s.from, chain: undefined } as never);
      receipt = await pc.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") status = "reverted";
    } catch (e) {
      const err = e as { shortMessage?: string; cause?: { data?: { errorName?: string; args?: readonly unknown[] }; reason?: string; raw?: string; signature?: string } };
      const c = err.cause;
      status = c?.data?.errorName
        ? `revert: ${c.data.errorName}(${(c.data.args ?? []).map((x) => String(x)).join(", ")})`
        : `revert: ${c?.reason ?? c?.raw ?? c?.signature ?? (err.shortMessage ?? String(e)).split("\n")[0]}`;
      await networkHelpers.mine(); // keep the chain advancing identically in every run
    }
    const events: string[] = [], transfers: string[] = [], spendable: Obs["spendable"] = [];
    for (const l of receipt?.logs ?? []) {
      if (same(l.address, PROXY)) {
        if (l.topics[0] === SPENDABLE_TOPIC) {
          const ev = decodeEventLog({ abi, data: l.data, topics: l.topics }) as unknown as { args: { player: Address; amount: bigint } };
          spendable.push({ player: getAddress(ev.args.player), amount: ev.args.amount }); // allowed difference 1, checked separately
          continue;
        }
        events.push(`${l.topics.join(",")}|${l.data}`);
      } else if (same(l.address, G_DOLLAR)) {
        try {
          const ev = decodeEventLog({ abi: erc20Abi, data: l.data, topics: l.topics }) as { eventName: string; args: { from: Address; to: Address; value: bigint } };
          if (ev.eventName === "Transfer") transfers.push(`${getAddress(ev.args.from)}>${getAddress(ev.args.to)}:${ev.args.value}`);
        } catch { /* other G$ events */ }
      }
    }
    obs.push({ status, events, transfers, spendable });
    console.log(`  ${label} ${s.name}: ${status}${spendable.length ? ` (+${spendable.map((x) => x.amount).join(",")} spendable XP)` : ""}`);
  }
  const fields = ["xp", "streakCount", "lastPlayTimestamp", "shieldCount", "undoCredits", "usernames", "getXpBoost", "bestScore", "bestTile", "claimedMilestones", "referrerOf", "referralCount", "sessions"];
  const state: Record<string, unknown> = {};
  for (const p of PLAYERS) for (const f of fields) state[`${f}(${p})`] = await read(f, [p]);
  state.getLeaderboard = await read("getLeaderboard");
  state.getUsernames = await read("getUsernames", [PLAYERS]);
  state.cosmetics = await read("getCosmeticsOwned", [M, [1n, 2n, 3n, 4n, 5n]]);
  state.prices = [await read("shieldPrice"), await read("boost2xPrice"), await read("boost5xPrice"), await read("undoPrice")];
  state.wiring = [await read("gDollar"), await read("identity"), await read("ubiRecipient"), await read("owner")];
  for (const p of [...PLAYERS, PROXY, UBI_SCHEME]) state[`G$(${p})`] = await gBal(p);
  return { obs, state };
}

const snap = await networkHelpers.takeSnapshot();
console.log("\nRun A: live UBI v3");
const A = await runScript("A");
await snap.restore();

console.log("\nRun B: the Safe upgrades to the XP conversion implementation (conversion off)");
const impl = await viem.deployContract("Game2048", [UBI_SCHEME]);
const safe = await wallet(SAFE);
await pc.waitForTransactionReceipt({ hash: await safe.writeContract({ address: PROXY, abi, functionName: "upgradeToAndCall", args: [impl.address, "0x"], account: SAFE, chain: undefined } as never) });
if (!same(await implAt(), impl.address) || !same(await read("owner") as string, SAFE)) throw new Error("upgrade setup failed");
const upgraded = await networkHelpers.takeSnapshot();
const B = await runScript("B");
await upgraded.restore();

console.log("\nRun C: upgraded, and the Safe sets the approved conversion parameters (conversion on)");
await pc.waitForTransactionReceipt({ hash: await safe.sendTransaction({ to: PROXY, data: setParamsCalldata(APPROVED), account: SAFE, chain: undefined } as never) });
if ((await read("weeklyCapXp")) !== APPROVED.weeklyCapXp) throw new Error("setConversionParams setup failed");
const C = await runScript("C");

// ── Compare ─────────────────────────────────────────────────────────────────────
const results: { ok: boolean; what: string; detail?: string }[] = [];
const check = (ok: boolean, what: string, detail?: string) => results.push({ ok, what, detail });
const ser = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

function compare(label: string, X: typeof A, Y: typeof B, fromLive: boolean) {
  steps.forEach((s, i) => {
    const a = X.obs[i], b = Y.obs[i];
    const wantSpendable = s.xp !== undefined && b.status === "ok" ? [{ player: s.from, amount: s.xp }] : [];
    const spendableOk = (fromLive ? a.spendable.length === 0 : ser(a.spendable) === ser(b.spendable)) && ser(b.spendable) === ser(wantSpendable);
    if (fromLive && s.undoFix) {
      const want = s.undoFix === "burns" ? ["ok", "revert: NotPlayer()"] : ["revert: InsufficientUndoCredits()", "revert: NotPlayer()"];
      const ok = a.status === want[0] && b.status === want[1] && b.events.length === 0 && b.transfers.length === 0;
      check(ok, `${label} ${s.name}: ${a.status} → ${b.status} (intended)`, ok ? undefined : `A ${ser(a)}\nB ${ser(b)}`);
      return;
    }
    const ok = a.status === b.status && ser(a.events) === ser(b.events) && ser(a.transfers) === ser(b.transfers) && spendableOk;
    check(ok, `${label} ${s.name}: ${b.status}${b.spendable.length ? `, +${b.spendable[0].amount} spendable XP` : ""}`,
      ok ? `${b.events.length} events, ${b.transfers.length} G$ transfers identical` : `A ${ser(a)}\nB ${ser(b)}`);
  });
  for (const [k, va] of Object.entries(X.state)) {
    const vb = Y.state[k];
    if (fromLive && k === `undoCredits(${SOSO})`) {
      check((vb as bigint) - (va as bigint) === 1n, `${label} ${k}: one more than on UBI v3 (R couldn't burn it)`, `${va} → ${vb}`);
    } else check(ser(va) === ser(vb), `${label} ${k} identical`, ser(vb).slice(0, 120));
  }
}
compare("A→B", A, B, true);
compare("A→C", A, C, true);
compare("B→C", B, C, false);
check(A.obs.some((o) => o.status === "ok") && A.obs.some((o) => o.status.startsWith("revert")), "the script exercised both successes and reverts", `${A.obs.filter((o) => o.status === "ok").length} ok, ${A.obs.filter((o) => o.status !== "ok").length} reverts`);
check(A.obs[1].transfers.some((t) => t.startsWith(`${getAddress(PROXY)}>${M}`)), "the milestone reward path paid G$ (every run alike)", A.obs[1].transfers.join(" "));
check(A.obs.some((o, i) => steps[i].purchase && o.transfers.some((t) => t.includes(`>${getAddress(UBI_SCHEME)}:`))), "purchases send 5% to the UBIScheme (every run alike)");
const totalSpendable = steps.reduce((n, s) => n + (s.xp ?? 0n), 0n);
check(B.obs.flatMap((o) => o.spendable).reduce((n, x) => n + x.amount, 0n) === totalSpendable, `B credits exactly the scored games' XP before boosts as spendable (${totalSpendable} XP)`);

for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.what}${r.detail ? ` (${r.detail})` : ""}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\nFEATURE PARITY FAILED: ${failed} of ${results.length}` : `\nFEATURE PARITY PASSED: ${results.length} of ${results.length}. Nothing was broadcast to mainnet. (UBI v3 ${PREVIOUS_IMPL} vs XP conversion ${impl.address} on the fork, block ${forkBlock})`);
process.exit(failed ? 1 : 0);
