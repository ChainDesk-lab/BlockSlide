# XP to G$ conversion go-live runbook (PR #110)

After this release, XP comes in two kinds. **Lifetime XP** works as it does today: it sets rank and never goes
down. **Spendable XP** is credited for each game from the upgrade on. Verified players can convert it each week
into a share of a weekly G$ pool that the Safe sets. The approved trial (10 Dec 2026) runs for 4 weeks from the
game treasury:
- a pool of 10,000 G$ a week;
- at most 0.04 G$ per XP, so at most 2,000 G$ per person per week;
- conversions of at least 1,000 XP;
- at most 50,000 XP per person per week.

The same upgrade also fixes `consumeUndo`: until now anyone could burn another player's paid undo credits.

There are three Safe transactions and one deploy. Each has a read-only check, and you don't start the next step
until that check prints `ALL n CHECKS PASSED`.

| # | What | Who sends it | Gas (rehearsal) |
|---|---|---|---|
| 0 | Preflight checks and rehearsal at the current block | nobody (read-only) | none |
| 1 | Deploy the new implementation | any wallet holding ≥ 1.3 CELO (it gets no rights) | 4,195,711 |
| 2 | `upgradeToAndCall(newImpl, 0x)`: conversion is still **off** | the Safe: 2 of 3 sign, 1 executes | 79,375 |
| 3 | The "Convert XP" screen on Production (follow-up PR) | Vercel | none |
| 4 | `setConversionParams(10,000 G$, 0.04 G$, 1,000, 50,000)` on a **Monday** | the Safe | 161,765 |
| 5 | First conversion, then the first claim the Monday after | a verified player (not the team) | convert 111,134 (358,476 for a week's first, which opens it); claim 228,431–282,640 |
| 6 | Every week: `STEP=status`. In week 4: pool-off (end of the trial) | the Safe for pool-off | ≈ 80,000 |

Between steps 2 and 4, players earn spendable XP but can't convert it. Spendable XP starts at 0 for everyone at
the upgrade (approved default 1), so upgrading a week or more before step 4 gives players XP to convert on day one.

## Addresses

| | |
|---|---|
| Game2048 proxy (every transaction goes **to** this) | `0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6` |
| Owner: Safe (SafeL2 1.5.0, 2 of 3, Celo) | `0x53C12c3F238F41a57282579aC659A1741375C773` |
| Safe signers | `0xA536044EF08E59846eCc4f94751364f66CC10c9a`, `0x0c9a19a1A70CF2dE67F8Fab745c257D2f5fdBc18`, `0x17E3D36Ec33847C564d7b00fE616Cf41309Eb6F8` |
| Live implementation (UBI v3, live since 9 Dec; the rollback target) | `0xE6365e2C4939bD10dd246d07eB193A528e0116Bd` (code keccak `0x53e6cbbe…ab89`) |
| UBI recipient: GoodDollar UBIScheme (unchanged; the new build keeps it) | `0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1` |
| GoodDollar Identity (`game.identity()`) | `0xC361A6E67822a0EDc17D899227dd9FC50BD62F42` |
| G$ | `0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A` |
| Team wallets (don't convert: approved default 6) | `0x6816…e112`, `0xcb6f…1838`, the Safe and its 3 signers. The checks read the signers on-chain. |

**One person, one weekly cap.** `convertXp` asks GoodDollar's Identity for the wallet's root
(`getWhitelistedRoot`). A verified wallet is its own root, a connected account has its verified wallet as root,
and an unverified wallet has none and can't convert. The cap of 50,000 XP a week is per root. Each wallet still
claims its own G$.

## Before you start

Run everything from a checkout of PR #110 (`feat/xp-conversion`) after `npm ci`, and always pass
`--build-profile production`. The checks compare your local build against the reviewed build hashes
(`XP_BUILD` in `scripts/release/xpConversionGoLive.ts`) and fail if the default profile overwrote it.

```bash
npx hardhat build --build-profile production
npx hardhat test --build-profile production                 # expect 123 passing, 0 failing (master: 77)
forge test --match-contract Invariant                       # expect 7 passed (256 runs × depth 100 each)
npx hardhat run --build-profile production scripts/checks/check-storage-layout.ts
# expect: STORAGE LAYOUT MATCH: 39 of 39 (slots 0–53 as live, 9 new at 54–62)
```

**Rehearse at the current block** (about 5 minutes each; nothing touches mainnet):

```bash
CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat run --build-profile production scripts/checks/rehearse-xp-conversion.ts
# expect: REHEARSAL PASSED: 52 of 52

CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat run --build-profile production scripts/checks/feature-parity-xp-conversion.ts
# expect: FEATURE PARITY PASSED: 337 of 337
```

The second one plays the same 34 player actions on UBI v3, after the upgrade, and after the parameters, and
requires identical results apart from the two intended changes (see "What the rehearsal proved").

**Preflight** (read-only, against forno):

```bash
STEP=preflight DEPLOYER=<the wallet that will deploy> \
  npx hardhat run --build-profile production scripts/release/check-xp-conversion.ts
```

You should see `ALL 12 CHECKS PASSED` (11 without `DEPLOYER`). The checks:
- the reviewed build (creation and runtime code);
- the Safe owns the game, and the proxy runs UBI v3 with the pinned code;
- the Safe is 1.5.0, 2 of 3, with no modules or guard, and 2 signers can pay gas;
- GoodDollar Identity answers `getWhitelistedRoot` as expected (a verified wallet is its own root, an
  unverified one has none);
- the treasury covers the 4-week trial (40,000 G$) and stays above the 20,000 G$ alert;
- the current gas price;
- the deployer holds 1.5× the deploy cost.

On 10 Dec (block 85,035,914) the treasury held 66,925 G$. Gas was 202.5 gwei, so the deploy (4,195,711 gas)
costs ≈ 0.85 CELO. The implementation has no owner and its initializer is disabled, so whoever deploys it gets
no rights over the game.

## Step 1: deploy the implementation

```bash
npx hardhat ignition deploy ./ignition/modules/Game2048XpConversionImpl.ts --network celo --build-profile production
```

Ignition adds one entry, `Game2048XpConversionImpl#Game2048XpConversion`, to
`ignition/deployments/chain-42220/deployed_addresses.json` and keeps every earlier entry. That address is
**IMPL**. Commit the updated `ignition/deployments/chain-42220/` to the PR.

**Check:**

```bash
STEP=deploy IMPL=<IMPL> TX=<deploy tx hash> npx hardhat run --build-profile production scripts/release/check-xp-conversion.ts
# ALL 8 CHECKS PASSED
```

The checks:
- the deployed code is the reviewed build, and its only immutables are the UBIScheme and its own address;
- `ubiRecipient()`, `UBI_CONTRIBUTION_BPS()` = 500, `proxiableUUID()` and `supportsXpConversion()` are as expected;
- its initializers are disabled;
- the proxy still runs UBI v3;
- the deploy transaction used the reviewed creation code with the UBIScheme as its argument.

If it fails, **don't upgrade to that address.** An implementation the proxy doesn't point to does nothing.

## Step 2: the Safe upgrades the proxy (conversion stays off)

**Make the Transaction Builder file.** The script checks IMPL first and refuses to write the file unless IMPL is
exactly the reviewed build:

```bash
ACTION=upgrade IMPL=<IMPL> npx hardhat run --build-profile production scripts/release/make-xp-conversion-safe-batch.ts
```

It writes `release/safe/xp-upgrade-to-<IMPL>.json` and prints:
- the data: `0x4f1ef286` + IMPL padded to 32 bytes + `…0040` + 32 zero bytes, which is `upgradeToAndCall(IMPL, 0x)`;
- the **Safe transaction hash at the Safe's next nonce** (4 on 10 Dec), checked against the Safe's own
  `getTransactionHash`.

If another Safe transaction runs first (for example the badges' `setRaceRoot`), every nonce below moves up by
one. Make the file again just before signing. The hash it prints is the one that counts.

**Propose and sign** in Safe{Wallet} (app.safe.global), on the Celo Safe `0x53C1…C773`:
1. Apps → **Transaction Builder** → drag the JSON file onto the page. If it warns about the checksum, the file
   was edited: stop and make it again.
2. The batch has one transaction: To = the proxy, value 0, the data above. Then **Create Batch** → **Send Batch**.
3. On the Safe's confirmation screen, check all of these:
   - To = `0xD551…ceB6`;
   - value 0;
   - the data byte for byte;
   - operation **Call**, not DelegateCall or MultiSend;
   - the nonce the script printed;
   - the *safeTxHash* (under advanced details) equals the hash the script printed.

   If any of them differs, don't sign.
4. First signer signs. Second signer opens Transactions → Queue, makes the same checks, then signs and
   **executes**. The executor pays ~80,000 gas, about 0.016 CELO at 202.5 gwei.

Once a transaction has 2 signatures, **anyone** can execute it. To stop a fully signed transaction that
hasn't run yet, execute a rejection at the same nonce (Queue → Reject).

**Check:**

```bash
STEP=upgrade IMPL=<IMPL> TX=<execution tx hash> npx hardhat run --build-profile production scripts/release/check-xp-conversion.ts
# ALL 9 CHECKS PASSED
```

The checks:
- the proxy's slot holds IMPL, and the Safe still owns it;
- through the proxy, the UBI settings, `gDollar()` and `identity()` are unchanged;
- `supportsXpConversion()` answers, and conversion is off (pool, ceiling, minimum, cap and reserved all 0);
- `consumeUndo(someone else)` reverts `NotPlayer`;
- the transaction emitted `ExecutionSuccess` and `Upgraded(IMPL)`;
- prices, settings, the treasury and 5 real players' fields are identical in the block before and the upgrade block;
- spendable XP is 0 for those players.

Nothing changes for players yet, except that the game now credits spendable XP (visible on-chain only) and only
the player can spend their own undo credits.

## Step 3: the "Convert XP" screen

Players need a screen to convert and claim. That is the design's frontend step and comes as its own PR (not in
this one). It should read `spendableXp`, `currentWeek`, `weekRate` and `claimable`, and hides the button for team
wallets (policy). Don't do step 4 until that screen is live on Production and has been tried with one verified test
wallet on a Preview against the upgraded contract.

**The treasury alert ships with this PR.** Once it is merged (master deploys to Production), it works before and
after the upgrade:
- `/api/treasury` serves the balance, reserved G$, free G$ and the alert line;
- `/admin/payouts` shows a red warning when free G$ is below the line;
- a cron, `/api/treasury/check` (hourly at :15, `vercel.json`), sends a Telegram message when free G$ goes below
  the line, once a day while it stays low, and when it recovers (5% above the line).

The cron needs these Production variables:

| Variable | Value |
|---|---|
| `CRON_SECRET` | already set (7 Dec); the route answers `unauthorised` without it |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | the bot and chat that get the alerts. Without them the cron reports `not_configured` and retries each hour. |
| `TREASURY_ALERT_G` | optional, whole G$; default 20000 |

To test the alert without waiting for a low treasury, set `TREASURY_ALERT_G` above the balance on a Preview
and call the route with the secret. Then remove it.

## Step 4: the Safe sets the parameters (on a Monday)

Weeks start Monday 00:00 UTC (approved default 5). The pool and ceiling take effect when a week opens, which is
the first conversion of that week. Set the parameters early on a Monday so the first trial week is a full week.
For example, on Monday 14 Dec 2026 (week 2972), the trial weeks are 2972–2975, which ends on Sunday 10 Jan 2027.

```bash
ACTION=set-params npx hardhat run --build-profile production scripts/release/make-xp-conversion-safe-batch.ts
```

The script refuses unless:
- the proxy runs the conversion code;
- the free treasury covers 4 weeks of the pool (40,000 G$).

It writes `release/safe/xp-set-params-approved.json`:

| | |
|---|---|
| Call (to the proxy, value 0) | `setConversionParams(10000e18, 0.04e18, 1000, 50000)` |
| Data | `0xc52fbdd600000000000000000000000000000000000000000000021e19e0c9bab2400000000000000000000000000000000000000000000000000000008e1bc9bf04000000000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000c350` |
| Safe tx hash at nonce 5 (right after the upgrade at 4) | `0xb45dd2b0d864bf409bf64cc542943b87a88bf8f02bad828176a7f4fca0dde84a` |
| at nonce 6 | `0x432e1344f3d44c311bbc6a329e569aef9184477e566725e388f87462832b37bf` |

Sign and execute it like step 2.

**Check:**

```bash
STEP=params TX=<execution tx hash> npx hardhat run --build-profile production scripts/release/check-xp-conversion.ts
# ALL 4 CHECKS PASSED
```

The checks:
- the approved values are set;
- the free treasury covers 4 weeks;
- the transaction emitted `ConversionParamsSet` with those values.

## Step 5: the first conversion and the first claim

A verified player who isn't on the team converts at least 1,000 spendable XP. The first conversion of a week
opens it: the contract reserves the whole pool (10,000 G$) from the free treasury, so it can't be withdrawn or
used for milestone rewards.

```bash
STEP=convert TX=<conversion tx hash> npx hardhat run --build-profile production scripts/release/check-xp-conversion.ts
# ALL 8 CHECKS PASSED
```

The checks:
- exactly one `XpConverted`, and the converter's GoodDollar root matches the event;
- spendable XP fell by exactly the XP converted, and lifetime XP didn't change;
- if this conversion opened the week, exactly one pool was reserved;
- reserved G$ ≤ the treasury balance;
- the converter isn't a team wallet. If this fails, the conversion happened anyway: it is a policy breach to
  handle with the player, and the G$ is still owed to them.

After the week ends (Monday 00:00 UTC), the first claim closes it. The rate is min(pool ÷ XP converted, 0.04 G$),
so each converter gets XP × rate, and the rest of the pool returns to the free treasury. Claims don't expire
(approved default 3).

```bash
STEP=claim TX=<claim tx hash> npx hardhat run --build-profile production scripts/release/check-xp-conversion.ts
# ALL 5 CHECKS PASSED
```

The checks:
- every claimed week is closed;
- paid = XP × rate, and the rate is ≤ that week's ceiling;
- one G$ transfer of exactly that total went to the player;
- reserved G$ fell by exactly what was paid plus what closing returned.

## Step 6: every week, and the end of the trial

```bash
STEP=status npx hardhat run --build-profile production scripts/release/check-xp-conversion.ts
# ALL 5 CHECKS PASSED
```

It prints this week's pool, XP converted and estimated rate, the settings, and the balance, reserved and free
G$. The checks:
- reserved ≤ balance;
- free G$ is above the 20,000 G$ alert;
- free G$ can open next week's pool;
- no team wallet converted XP this week.

**End of the trial (week 4).** `pool-off` sets the pool to 0, so no new week opens; a week that is already open
runs to its end and is paid in full. Execute it **during week 4, after `STEP=status` shows week 4 open** (a pool
on its line). Before that, week 4 wouldn't open at all. After week 4's Monday, week 5 could open.

```bash
ACTION=pool-off npx hardhat run --build-profile production scripts/release/make-xp-conversion-safe-batch.ts
```

Data: `0xc52fbdd6` + pool 0 + the current ceiling, minimum and cap. With the approved values that is
`0xc52fbdd60000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008e1bc9bf04000000000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000c350`.
The script prints the hash for the Safe's nonce at that time. Players can keep converting into the open week
until it ends, and keep claiming afterwards.

**Treasury.** 4 full weeks pay out at most 40,000 G$. From 66,925 G$ (10 Dec) that leaves ≈ 26,900 G$ before
milestone rewards and Shop income. The alert fires below 20,000 G$ free.

## Stopping and rolling back

| Situation | Action (`make-xp-conversion-safe-batch.ts`) | Effect |
|---|---|---|
| Something is wrong with conversions (abuse, a bug, a wrong rate) | `ACTION=stop`: cap 0 | `convertXp` reverts `ConversionOff` at once. Open weeks still close and are paid; claims keep working. Hash with approved values: nonce 5 `0x3db09da5…6425`, nonce 6 `0x6a4acb33…847f`, nonce 7 `0x1a1f6ac4…c70b`. |
| The trial ends, or the treasury runs low | `ACTION=pool-off`: pool 0 | No new week opens; an open week runs to its end. Nonce 6 `0x5f8fac30…e0a3`, nonce 7 `0xa7dffd92…f87d`. |
| Players report broken games, or a step's check fails after step 2 | `ACTION=rollback-upgrade` | The proxy runs UBI v3 again. Check with `STEP=rollback-upgrade TX=…` (4 checks). Nonce 5 `0x0ea51c16…656b`, nonce 6 `0x4b44ec27…47d0`, nonce 7 `0x51e32e86…18a2`. |

Rollback data: `0x4f1ef286000000000000000000000000e6365e2c4939bd10dd246d07eb193a528e0116bd` + `…0040` + 32 zero bytes.

**Before rolling back with conversions open or unclaimed, stop first and let claims finish.** UBI v3 has no
claim function, so G$ reserved for converters would sit in the contract until an upgrade brings the code back.
The storage stays: upgrading to IMPL again brings back every spendable balance, week and claim. The rehearsal
proved that. While UBI v3 runs, `withdrawTreasury` has no reserved-G$ limit again, so don't withdraw what
converters are owed.

| If this fails | State | What to do |
|---|---|---|
| Step 1 fails, or the command is interrupted | the proxy is untouched | Run the same command again: Ignition resumes from its journal. |
| `STEP=deploy` fails for the deployed address | the proxy is untouched | **Don't upgrade to it.** Find the cause before deploying again. |
| Step 2: the Safe execution reverts or emits `ExecutionFailure` | the proxy still runs UBI v3 (`STEP=upgrade` fails on the slot) | Investigate. If you won't retry, use Queue → Reject at the same nonce. |
| `STEP=params` fails | the values are wrong or unfunded | `ACTION=stop` at once, then investigate. A custom file needs all four of `POOL_G`, `CEILING_G`, `MIN_XP` and `CAP_XP`. |
| `STEP=convert` or `STEP=claim` fails | conversions are on | `ACTION=stop`, then investigate with the transaction. |

## What the rehearsal proved (10 Dec 2026)

Each run below happened on a fork of Celo mainnet, in the order above, on this branch (master `a48e7fcb` + PR #110).
The UBI v3 implementation was live at each fork block.

| Run | Fork block | Result |
|---|---|---|
| In-process (`CELO_FORK_URL=… hardhat run …`) | 85,037,298 | **52 of 52** checks passed (and 85,036,423) |
| Fork node, running this runbook's commands exactly (the Ignition deploy, the Safe-file script ×5, the step checks ×8 from preflight to rollback) | 85,037,442 | **66 of 66** passed; 14 of 14 runbook commands (and 85,036,813) |
| Feature parity (`scripts/checks/feature-parity-xp-conversion.ts`): 34 player actions on UBI v3, after step 2, and after step 4 | 85,037,066 | **337 of 337** passed |

- **Feature parity.** From one snapshot, the same actions ran three times, each at the same fixed timestamp:
  1. on the live UBI v3;
  2. after the upgrade;
  3. after the parameters.

  The actions covered sessions, scores with milestone rewards and the leaderboard, a 2× boost, a shield used up
  by missed days, undo, cosmetics, an unverified player, session expiry, referrals and usernames. 13 of them
  must revert.

  Every action had the same result, the same revert reason, the same game events, the same G$ transfers and the
  same 5% to the UBIScheme. Every player field, the leaderboard, usernames, cosmetics, prices and G$ balances
  ended the same. The only differences were the intended ones:
  - each scored game also emitted `SpendableXpCredited` for exactly its XP before any boost: 10,000, 500, 3,000,
    1,800 and 1,250 XP, 16,550 in total;
  - a third party's `consumeUndo` on a real player's credits reverted `NotPlayer`. On UBI v3 it succeeded and
    burned one, so that player ended the upgraded runs with 3 credits instead of 2.

  Runs 2 and 3 were identical to each other: setting the parameters changes nothing until someone converts.
- **Safe steps.** Each Safe step ran from the Transaction Builder file the runbook's script writes. 2 of the
  Safe's real signers, impersonated on the fork, approved and executed it. The hash the script computes matched
  the Safe's own `getTransactionHash` at nonces 4 (upgrade), 5 (parameters), 6 (stop), 7 (rollback) and 8
  (upgrade again).
- **Upgrade.** It left 5 real players' fields unchanged: XP, streaks, shields, undo credits, usernames, boosts,
  scores, milestones, referrals, sessions and cosmetics. Prices, the catalog, the treasury, the leaderboard,
  `gDollar`, `identity` and `ubiRecipient` were unchanged too. Spendable XP was 0 for everyone and conversion was
  off.
- **Real verified players played, converted and claimed:**
  - 1234 earned 30,000 spendable XP;
  - Boloooo earned 60,000 with a 5-move combo;
  - Champee_01 bought a real 5× boost and earned 8,000 spendable XP but 40,000 lifetime XP (boosted XP isn't
    spendable, approved default 2).

  They converted 30,000, 50,000 (the cap) and 8,000 XP. The first conversion reserved exactly 10,000 G$. Several
  attempts reverted as they should:
  - more than the cap (`AboveWeeklyCap`);
  - 999 XP (`BelowMinimum`);
  - more than spendable (`NotEnoughSpendableXp`);
  - an unverified player (`NotVerifiedHuman`), although that player still earned spendable XP;
  - the Safe withdrawing reserved G$ (`AmountAboveFreeTreasury`);
  - closing the week before Monday (`WeekNotOver`).

  After Monday 00:00 UTC, 88,000 XP shared 10,000 G$ would be 0.1136 G$/XP. The 0.04 ceiling applied, so they were
  paid 1,200, 2,000 and 320 G$ (3,520 G$), each in one G$ transfer. The other 6,480 G$ returned to the free
  treasury, and reserved went back to 0.
- **Stop and rollback.** After the stop file, conversions reverted `ConversionOff`. The rollback file put UBI v3
  back with every player field unchanged, and a purchase still sent exactly 5% to the UBIScheme. Upgrading again
  brought back every spendable balance and the settings.
- **Fork-only edits.** The impersonated accounts were given CELO for gas.

To run the node variant yourself (Hardhat 3.8.0 ignores `hardhat node --fork`, hence the extra config):

```bash
CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat --config hardhat.celo-fork.config.ts node --network celoFork --build-profile production
NODE_MODE=1 npx hardhat run --network localhost --build-profile production scripts/checks/rehearse-xp-conversion.ts
```

**Tests behind it.** `contracts/Game2048XpConversion.t.sol` has:
- 36 unit tests;
- 3 reentrancy tests: a G$ token that calls back into `claimConversion` or `convertXp` during the claim's
  payout (both blocked), plus a control claim that pays;
- 7 invariants (Foundry, 256 runs × depth 100): reserved G$ is always backed and equals exactly what is owed;
  lifetime XP never falls; spendable XP is conserved; a week pays at most its pool and its ceiling; the per-person
  cap holds; only verified roots convert.

12 of 12 deliberate mutations of the contract were caught. Storage layout: slots 0–53 are byte-identical to the
live layout, and the 9 new variables are appended at 54–62.

## Approvals

Approved on 10 Dec 2026: option B (10,000 G$ a week, 0.04 G$ per XP, 1,000 XP minimum, 50,000 XP cap) as a
4-week trial from the game treasury, the six defaults, and the treasury alert. This runbook covers execution
only. The user signs and sends every mainnet transaction. Nothing here has been deployed.
