# XP to G$ conversion (Phase 3), as built in V9

> **Read this first.** The design below was approved on 10 Dec 2026. It was written against the pre-V8 layout
> (master a48e7fcb). The V9 release (branch `feat/v9-undo-xp`) differs in these ways:
>
> - **Baseline is V8.** The live implementation is `0x7a28DA31DedC9e3590E644a34BD7935Ed7a50c84` (master
>   `6e437412`, PR #119). The storage check compares against the live implementation's bytecode, not an old source.
> - **Slots 68–76, not 54–62.** V8 uses slots 54–67 (treasury, daily rewards, claims). The conversion state is
>   appended after slot 67, in the same order and types as the table below. `IMPLEMENTATION_VERSION` is 9.
> - **Daily reward claims also pay only from free G$.** V8's `claimDailyRewards` and the daily-reward progress view
>   use balance minus `conversionReserved`, the same rule as milestone rewards. The design text doesn't cover this
>   V8 path (it predates V8). Covered by `Game2048XpConversion.t.sol` (`test_DailyRewardClaimCannotSpendReservedGoodDollars`).
> - **Undo** is the `consumeUndo` fix only (player-only), as decided. Undo-at-submit is not in V9.
> - **Verification:** `contracts/Game2048V9Fork.t.sol` runs on a Celo fork of the live proxy (upgrade, V8-vs-V9
>   parity, undo, and a conversion lifecycle with a verified player). `scripts/checks/check-storage-layout.ts` checks
>   the layout against the live bytecode (56 checks).
> - **Batches:** `scripts/release/make-v9-safe-batch.ts` writes the Safe files. See `docs/runbooks/V9_GO_LIVE_RUNBOOK.md`.
>
> Where this document and the code differ, the code and the V9 notes above win.

---

# XP to G$ conversion (Phase 3): design

Status: **approved 10 Dec 2026; code in this PR, nothing deployed.** The approvals were:
- option B as a 4-week trial from the game treasury (decision 1);
- the six recommended defaults (decisions 2–7);
- a treasury alert.

The contract, tests, fork rehearsal, go-live checks and runbook (`docs/runbooks/XP_CONVERSION_GO_LIVE_RUNBOOK.md`)
are in this PR. The "Convert XP" profile screen comes in a follow-up PR.

This upgrade of the game proxy `0xD551…ceB6` does three things:

1. **Splits XP in two.**
   - **Lifetime XP** is today's `xp`. It ranks players, it never goes down, and it is unchanged by this
     upgrade.
   - **Spendable XP** is a new balance that grows as players play and shrinks only when they convert it.
2. **Adds a weekly G$ pool, set by the Safe.** Verified players convert spendable XP during a week. After the
   week ends, they share the pool in proportion to the XP they converted, subject to a minimum, a
   per-person weekly cap and a ceiling on G$ per XP.
3. **Fixes `consumeUndo`.** Today anyone can burn anyone's paid undo credits. After the upgrade, only the
   player can spend their own (`NotPlayer`), as in PR #60.

The storage layout stays upgrade-safe: every new variable is appended after the last live slot (53). Go-live
follows the UBI upgrade's pattern (`docs/runbooks/UBI_GO_LIVE_RUNBOOK.md`): fork rehearsal, feature parity,
read-only checks after each step, Safe batch files, and a rollback.

## Decision 1: the weekly budget (approved 10 Dec 2026: option B)

> **Revised 28 Dec 2026:** the trial settings are now 10,000 G$ a week, ceiling 0.2 G$ per XP, minimum 1,000 XP per conversion, cap 10,000 XP per person a week. The option B numbers below are superseded for the trial.

**Approved: 10,000 G$ a week for a 4-week trial, paid from the game treasury.**

- **Pool:** 10,000 G$ a week, about $1.14 at the rate the team paid Season 5 prizes (8,741 G$ per $1, 28
  Nov 2026).
- **Most one person can get:** 2,000 G$ a week (20% of the pool). That's a cap of 50,000 XP a week at a
  ceiling of 0.04 G$ per XP.
- **Minimum conversion:** 1,000 XP.
- **Funding:** the game contract holds **66,945 G$** (read 10 Dec 2026). Four full weeks need at most
  40,000 G$, leaving about 27,000 G$ for milestone rewards, which paid 0–190 G$ a week over the last month.
  The Safe holds 8 G$, so any top-up starts with sending G$ to the Safe.
- **After 4 weeks:** review the payouts and set the next budget with one Safe transaction.

This isn't paid for by Shop revenue. Outside the race, players spent 0–750 G$ a week in the Shop. The pool is
a reward budget, like race prizes; Season 5's five-day race paid 192,308 G$.

### What players earned (measured, read-only, 10 Dec 2026)

Weekly lifetime-XP gain per wallet, from the live subgraph at the Monday 00:00 UTC boundaries (blocks
82,281,641 → 85,014,235). The table counts only wallets that are GoodDollar-verified today and aren't team
wallets (owners, the Safe and its signers, the funding wallet).

| Week | Verified earners | XP earned | Median | Largest | Shop revenue (players) | Milestone rewards |
|---|---:|---:|---:|---:|---:|---:|
| 9–16 Nov | 1 | 1,530 | 1,530 | 1,530 | 0 G$ | 0 G$ |
| 16–23 Nov | 5 | 116,680 | 1,940 | 90,290 | 750 G$ | 5 G$ |
| 23–30 Nov (race) | 49 | 1,533,358 | 640 | 402,700 | 17,000 G$ | 130 G$ |
| 30 Nov–7 Dec | 12 | 76,980 | 1,410 | 58,445 | 0 G$ | 190 G$ |
| 7–10 Dec (partial) | 1 | 1,270 | 1,270 | 1,270 | 0 G$ | 0 G$ |

Every verified earner's GoodDollar root is their own wallet (64 of 64), so nobody uses connected accounts
today.

### The options, replayed on those weeks

Each option assumes every verified earner converted all of that week's XP, capped, if it was at least
1,000 XP. That's an upper bound: under decision 3, boosted XP wouldn't count. "Returned" is the part of the
pool that stays in the treasury because the per-XP ceiling was reached.

| Option | Pool / week | Most per person / week | Cap (XP) | Ceiling (G$/XP) | Paid: normal week* | Paid: race week | Paid: all 4.4 weeks |
|---|---:|---:|---:|---:|---:|---:|---:|
| A, cautious | 5,000 G$ ($0.57) | 1,000 G$ | 50,000 | 0.02 | 1,321 G$ | 5,000 G$ | 7,900 G$ ($0.90) |
| **B, recommended** | **10,000 G$ ($1.14)** | **2,000 G$** | **50,000** | **0.04** | **2,642 G$** | **10,000 G$** | **15,801 G$ ($1.81)** |
| C, growth | 25,000 G$ ($2.86) | 5,000 G$ | 100,000 | 0.05 | 3,725 G$ | 25,000 G$ | 34,688 G$ ($3.97) |

\* 30 Nov–7 Dec: 8 players could convert.

Under B in the race week, 17 players could convert, at 0.031 G$/XP; the most anyone got was 1,548 G$. In a
normal week the ceiling decides the payout, so the pool isn't emptied by a quiet week. At today's G$ price
these are small amounts in dollars. If the aim is a reward players notice, option C, or B with a higher
ceiling, does more. The contract takes any values up to its hard limits (below), so the Safe can change
course without another upgrade.

## What players see

- **Profile:** two numbers.
  - **Lifetime XP** (rank, unchanged).
  - **Spendable XP**, with **Convert** (verified players only).
- **This week:** the pool, the XP converted so far by everyone, the current estimate of G$ per XP (never
  above the ceiling), and how much of your weekly cap is left.
- **After the week:** weeks end Monday 00:00 UTC (01:00 WAT). The G$ is claimable with **Claim** on the
  profile; one transaction claims every finished week. It goes to the wallet that converted.
- **Leaderboard and rank:** unchanged. Converting never lowers lifetime XP.

## Rules

| Rule | Design |
|---|---|
| Lifetime XP | `xp[player]`, exactly as today: every game adds XP (score/10, ×5 for a 5-move combo, × an active boost). Never decreases. Rank, leaderboard and the subgraph keep using it. |
| Spendable XP | `spendableXp[player]`, new. It starts at **0 for everyone at the upgrade** (decision 2). Each game adds the XP **before** any purchased boost (decision 3); the combo multiplier counts. Converting subtracts from it. |
| Who can convert | A wallet whose GoodDollar root is non-zero: `identity.getWhitelistedRoot(wallet)`. A verified wallet's root is itself; a connected account's root is its verified owner. Checked at each conversion. |
| One person, one cap | The weekly cap is counted per GoodDollar root, so one verified face gets one cap across connected wallets. |
| Minimum and cap | Each conversion is at least `minConversionXp`. A person's conversions in one week add up to at most `weeklyCapXp`. |
| The week | `week = (block.timestamp + 3 days) / 7 days`: weeks run Monday 00:00 UTC to the next Monday. |
| The pool | `weeklyPool`, set by the Safe. A week's pool is fixed at its first conversion. That conversion reverts with `PoolNotFunded` unless the treasury's free G$ covers the whole pool, so a pool is never promised without the G$ behind it. The pool is then reserved. A week with no conversions reserves nothing. |
| Payout | After the week ends: `rate = min(pool / totalXp, ceiling)` (G$ per XP, fixed when the week closes; the ceiling is the one in force when the week opened). Each converter gets `theirXp × rate`. The part of the pool above `rate × totalXp` returns to the free treasury when the week closes. |
| Claims | Anyone can close a finished week (`closeWeek`), and a claim closes it if needed. A player claims any finished weeks with `claimConversion(weeks)`. The G$ is sent to the converting wallet. Verification isn't checked again at claim, since the XP was already given up. Claims don't expire (decision 4). |
| Turning it off | The Safe sets the cap to 0, which stops conversions at once, including in an open week. Or it sets the pool to 0, which stops new weeks from opening. Reserved G$ always stays claimable. |

## Contract changes

### Storage (appended; slots 0–53 unchanged)

The live layout (`Game2048.sol`, `master` a48e7fcb = live implementation `0xe636…16bd`) uses slots 0–53. The
last variable is `cosmeticsOwned` in slot 53. OpenZeppelin v5's `Initializable` and `Ownable` use
namespaced (ERC-7201) storage, and `ReentrancyGuardTransient` uses none, so neither takes linear slots. New
state goes after slot 53, in this order:

| Slot | Variable | Meaning |
|---:|---|---|
| 54 | `mapping(address => uint256) spendableXp` | per wallet |
| 55 | `uint256 weeklyPool` | G$ (wei) per week; 0 = off (the state after the upgrade) |
| 56 | `uint256 maxRatePerXp` | ceiling, G$ wei per XP |
| 57 | `uint256 minConversionXp` | |
| 58 | `uint256 weeklyCapXp` | per GoodDollar root per week |
| 59 | `uint256 conversionReserved` | G$ owed: pools of weeks not yet closed, plus unclaimed shares |
| 60 | `mapping(uint256 => ConversionWeek) conversionWeeks` | `{ pool, totalXp, ceiling, rate, closed }` |
| 61 | `mapping(uint256 => mapping(address => uint256)) convertedXp` | week → wallet → XP (zeroed on claim) |
| 62 | `mapping(uint256 => mapping(address => uint256)) personConvertedXp` | week → GoodDollar root → XP (the cap) |

No existing variable moves, changes type or is removed. Tests will assert the slots, as for UBI ("layout
MATCH"). The storage-layout check compares the new build's layout with the live one's, slot by slot.

### Functions

| Function | Who | What |
|---|---|---|
| `convertXp(uint256 xpAmount)` | a verified player | Checks root ≠ 0, the minimum, the cap and spendable XP. Opens the week's pool if needed (checks free G$, reserves it). Moves XP from spendable to the week. `nonReentrant`. |
| `closeWeek(uint256 week)` | anyone, after the week | Fixes the rate and releases the pool's unused part. Can be done once. |
| `claimConversion(uint256[] weeks)` | the converter | For each finished week, closes it if needed and pays `convertedXp × rate`. Effects before the transfer (`SafeERC20`, `nonReentrant`): G$ on Celo is a SuperToken. |
| `setConversionParams(pool, ceiling, minXp, capXp)` | owner (the Safe) | Each value must be within the hard limits. A change of pool or ceiling applies from the next week that opens; minimum and cap apply at once. |
| Views | anyone | `currentWeek()` (internal to the contract; the app computes the week itself), `conversionParams()` (pool, ceiling, minimum, cap), `conversionWeeks(week)`, `convertedXp`, `personConvertedXp`, `spendableXp`, `conversionReserved`. The rate and claimable amounts are computed from these (`weekRate` and `claimable` were removed to fit the 24 KB limit). |

**Hard limits** (constants, so only another reviewed upgrade can raise them):
- pool ≤ 1,000,000 G$ a week;
- ceiling ≤ 1 G$ per XP;
- cap ≤ 10,000,000 XP.

**Events** (as built):
- `XpConverted(player, week, xp, root)`;
- `ConversionWeekClosed(week, totalXp, rate, returned)`;
- `ConversionClaimed(player, week, xp, amount)`;
- `ConversionParamsSet(pool, ceiling, minXp, capXp)`.

**Errors** (as built):
- `NotVerifiedHuman` (existing);
- `BelowMinimum`, `AboveWeeklyCap`, `NotEnoughSpendableXp`;
- `ConversionOff`, `PoolNotFunded`;
- `WeekNotOver`, `WeekNotOpen`, `WeekAlreadyClosed`, `NothingToClaim`;
- `ParamAboveLimit`, `InvalidConversionParams` (ceiling 0, minimum 0, or minimum above a non-zero cap);
- `AmountAboveFreeTreasury`, `ConversionFundsReserved`;
- `NotPlayer`.

### Changes to existing functions

| Function | Change | Why |
|---|---|---|
| `_awardXp` | Also credits spendable XP: the game's XP before the boost multiplier (decision 3). | the split |
| `_sendReward` (milestone rewards) | Pays only from free G$ (balance − reserved). Otherwise it is unchanged: the reward stays unclaimed and pays on a later game. | Reserved pool G$ belongs to converters. |
| `withdrawTreasury` | Refuses more than the free G$ (`AmountAboveFreeTreasury`). | Same. The Safe can still change this with an upgrade, but not by accident. |
| `setTokens` | Refuses to change the G$ token while any G$ is reserved (`ConversionFundsReserved`). | Reserved G$ is counted in the current token. |
| `consumeUndo(address player)` | Reverts `NotPlayer` unless `player == msg.sender`. The signature is unchanged. | Anyone can burn anyone's paid credits today. The app never calls it (`useShop.ts`). |

Everything else is untouched: the game rules, XP earning, streaks, the Shop and its 5% UBI contribution,
usernames, referrals and the leaderboard.

### Invariants (fuzzed in Foundry before review)

1. `xp[p]` never decreases.
2. For each wallet: credited spendable XP = current spendable + XP converted. No XP is created by converting.
3. `conversionReserved ≤ gDollar.balanceOf(game)`, whatever sequence of games, conversions, closes, claims,
   rewards, withdrawals and parameter changes. This assumes the game has no outgoing G$ streams; it has none.
4. For each week: the sum of claims = `rate × totalXp` ≤ pool, and `rate` ≤ that week's ceiling.
5. Per GoodDollar root per week: converted XP ≤ the cap in force at each conversion.
6. A wallet's share of a week is paid once.
7. Only wallets with a non-zero GoodDollar root convert.

## Security and abuse

| Risk | Answer in this design |
|---|---|
| One person with many wallets | The cap is per GoodDollar root (one verified face). Unverified wallets can't convert. |
| A whale takes the pool | Per-person weekly cap (decision 1). |
| A quiet week: one converter takes the whole pool | The per-XP ceiling. The rest returns to the treasury. |
| Buy a boost, earn XP, convert to G$ (a pay-to-earn loop) | Boosted XP isn't spendable (decision 3). If you choose otherwise, the cap still limits it: with B, at most 2,000 G$ a week against 125 G$ per 5× boost. |
| Treasury drained, or rewards paying out converters' G$ | Reserved accounting; rewards and withdrawals use free G$ only; a pool opens only if fully covered; hard limits on parameters. |
| Reentrancy through G$ (a SuperToken with hooks) | `nonReentrant` on convert and claim; state changes before the transfer; `SafeERC20`. |
| Verification lapses before claiming | Claims aren't re-checked: the XP was given up when converting. |
| The Safe changes parameters mid-week | The pool and ceiling are fixed when the week opens. The cap and minimum apply at once, so the Safe can stop conversions in an emergency. |
| Undo griefing | `consumeUndo` is player-only. |
| Clients misreport scores | Unchanged and accepted today. Conversion makes XP worth G$, which raises the stakes of a modified client. The cap and ceiling limit what one person can get each week; the staked-challenges design (PR #109) describes server replay if that's ever needed. |

## Frontend and subgraph

- **Profile card "Convert XP":**
  - lifetime and spendable XP;
  - this week's pool, total converted, estimated rate and cap left;
  - **Convert**, for verified players only, with the same wallet and network checks as the Shop;
  - **Claim**, for finished weeks.
- **Turning it on:** it reads the contract directly and appears only when `IMPLEMENTATION_VERSION()` is 9 or higher
  and `weeklyPool > 0`.
- **Unchanged:** the leaderboard and rank.
- **Subgraph:** nothing is required. The live 2.0.0 ignores the new events and keeps indexing `XpEarned`
  (lifetime). A later subgraph version can index conversions for `/analytics`.

## Upgrade and go-live (same pattern as UBI)

Delivered with the code. The UBI scripts stay as they were, so the XP release has its own:
- `scripts/checks/rehearse-xp-conversion.ts` (in-process, or against a fork node running the runbook's commands);
- `scripts/checks/feature-parity-xp-conversion.ts` (UBI v3 vs after the upgrade vs after the parameters);
- `scripts/checks/check-storage-layout.ts`;
- `scripts/release/check-xp-conversion.ts` (`STEP`s);
- `scripts/release/make-xp-conversion-safe-batch.ts` (`ACTION`s: upgrade, set-params, stop, pool-off,
  rollback-upgrade);
- `scripts/release/xpConversionGoLive.ts` (shared values and the pinned build);
- `ignition/modules/Game2048XpConversionImpl.ts`;
- `docs/runbooks/XP_CONVERSION_GO_LIVE_RUNBOOK.md`.

**Treasury alert** (approved 10 Dec), in the frontend:
- `/api/treasury` serves the balance, reserved and free G$;
- `/admin/payouts` shows a red warning when free G$ is below `TREASURY_ALERT_G` (default 20,000 G$);
- an hourly cron, `/api/treasury/check`, sends a Telegram message through the existing `notifyOwner` when it goes
  low, once a day while low, and on recovery.

It reads `conversionReserved()` only after the upgrade; before it, free G$ is the whole balance.

| Step | Who | Read-only check afterwards |
|---|---|---|
| 0. Build, tests, storage-layout comparison, fork rehearsal, feature parity, preflight | nobody | `STEP=preflight`: owner is the Safe; the proxy runs `0xe636…16bd`; treasury, identity and G$ as expected. |
| 1. Deploy the implementation (any wallet; it gets no rights) | the user | `STEP=deploy`: bytecode equals the build; `ubiRecipient` is unchanged; initializers are disabled. |
| 2. The Safe upgrades the proxy (`upgradeToAndCall`, no call data; conversion stays off) | the Safe: 2 sign, 1 executes | `STEP=upgrade`: the implementation slot; owner unchanged; sampled player state identical before and after; `IMPLEMENTATION_VERSION()` is 9; `conversionParams()` is all zero; `consumeUndo(other)` reverts `NotPlayer`. |
| 3. Frontend PR with the profile card (stays hidden while the pool is 0) | review, merge | the card is hidden in production |
| 4. The Safe sets the approved parameters | the Safe | `STEP=params`: values and event. |
| 5. The first real conversion | a verified player | `STEP=convert TX=…`: week opened, pool reserved, spendable XP down, free G$ ≥ 0. |
| 6. After the first Monday: close and the first claim | anyone, then the player | `STEP=claim TX=…`: rate ≤ ceiling, payout = XP × rate, reserved down, the unused part released. |

**Rollback.**
- **Before step 4:** the Safe re-points the proxy to `0xe636…16bd`, the same as the UBI rollback. No
  conversion state exists yet.
- **After conversions have happened:** rolling back pauses conversions and claims, and the old code would
  let milestone rewards spend reserved G$. So the first response is to set the cap to 0 (stop) and keep the
  new code; roll back only for a bug in the new code. Storage persists, so upgrading again restores every
  balance and claim.

**Tests** (`contracts/Game2048XpConversion.t.sol`, run by Hardhat 3 and by Foundry), against master's baseline of
77/0 under `--build-profile production`:
- Foundry invariant tests for the 7 invariants above (256 runs × depth 100);
- Solidity unit tests for every rule, error and event, including the storage-slot assertions (`vm.load`),
  `consumeUndo` access, and rewards and withdrawals blocked from reserved G$;
- reentrancy through a G$ token that calls back during a claim;
- vitest for the treasury alert. The profile screen's tests come with its PR.

## Other decisions (all approved as recommended, 10 Dec 2026)

| # | Decision | Recommended | Alternative |
|---|---|---|---|
| 2 | Where spendable XP starts | **0 at the upgrade**: only XP earned from then on converts. It needs no snapshot and doesn't reward past farming. | Existing XP also counts. That needs a different design (spendable = lifetime − converted). Including past boosted XP, about 2.9M XP of this season's alone would compete for the first pools. |
| 3 | Boosted XP | **Not spendable**: only XP before the purchased boost converts (the combo still counts). That closes the buy-boost-to-earn-G$ loop. Boosts still raise rank. | Boosted XP converts too (bounded only by the cap). |
| 4 | Claim expiry | **None**: G$ waits until claimed. | Expire after N weeks, with unclaimed G$ freed. That needs one more check per claim. |
| 5 | Undo | **Only the `consumeUndo` fix**, as asked. Undo-at-submit (`submitScoreWithUndos`, PR #60's contract code) still has open approvals U-P1–U-P3 in `SEASON5_RELEASE_READINESS.md`. | Include undo-at-submit in the same upgrade: the code exists and was rehearsed on 26 Oct, and it saves a later upgrade. |
| 6 | Week boundary | **Monday 00:00 UTC** (01:00 WAT) | Another day or hour; this is a constant in the code. |
| 7 | Team wallets | **Policy:** team wallets don't convert, and the go-live checks list any conversion by an owner, the Safe or its signers. | An owner-set exclusion list (one more slot and one more check per conversion). |
