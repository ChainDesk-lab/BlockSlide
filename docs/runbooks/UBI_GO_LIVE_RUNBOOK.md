# UBI contribution go-live runbook (PR #97)

After this release, 5% of every paid Shop purchase goes to GoodDollar's UBIScheme, in the same transaction.
There are four on-chain steps and one indexing step. Each one has a read-only check, and you don't start the
next step until that check prints `ALL n CHECKS PASSED`.

| # | What | Who sends it | Typical gas |
|---|---|---|---|
| 0 | Preflight checks and rehearsal at the current block | nobody (read-only) | none |
| 1 | `transferOwnership(Safe)` on the game proxy | the current owner wallet `0xcb6f…1838` | ~34,000 |
| 2 | Deploy the new implementation | any wallet holding ≥ 1.1 CELO (it gets no rights) | ~3,420,000 |
| 3 | `upgradeToAndCall(newImpl, 0x)` | the Safe: 2 of 3 signers sign, 1 executes | ~80,000 |
| 4 | First paid Shop purchase | any player | ~370,000 |
| 5 | Subgraph `blockslide-leaderboard/3.0.1`, then the frontend URL switch | Goldsky + Vercel | none |

## Addresses

| | |
|---|---|
| Game2048 proxy (the game; every transaction goes **to** this) | `0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6` |
| Current owner wallet | `0xcb6f72152DB12546b21ef0dD5F614Ca532531838` |
| New owner: Safe (SafeL2 1.5.0, 2 of 3, Celo) | `0x53C12c3F238F41a57282579aC659A1741375C773` |
| Safe signers | `0xA536044EF08E59846eCc4f94751364f66CC10c9a`, `0x0c9a19a1A70CF2dE67F8Fab745c257D2f5fdBc18`, `0x17E3D36Ec33847C564d7b00fE616Cf41309Eb6F8` |
| Live implementation (V6; the rollback target) | `0x03225350AD18e2D6Aa5eA2ce421fC596357c2249` |
| UBI recipient: GoodDollar UBIScheme | `0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1` |
| G$ | `0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A` |

**Why the UBIScheme is the right recipient.** GoodDollar's own on-chain registry names it. The game's
`identity()` is GoodDollar's Identity contract `0xC361…2F42`, whose `nameService()` is `0x0F5d…FF4e`, and
`getAddress("UBISCHEME")` on that NameService returns `0x43d72Ff1…4A1`. GoodProtocol's published
`releases/deployment.json` lists the same address as `UBIScheme` under `production-celo`. It is the contract
that pays the daily UBI claims, and its G$ balance is what funds each day's pool. GoodCollective pays its own
5% protocol fee to the same address. The address is an immutable in the new implementation, so it can only
change through another reviewed upgrade. `STEP=preflight` and `STEP=purchase` look it up in the NameService
again each time.

## Before you start

Run everything from a checkout of PR #97 (`feat/ubi-contribution-v3`) after `npm ci`, and always pass
`--build-profile production`. The checks compare your local build against the reviewed build hashes and
fail if the default profile overwrote it.

```bash
npx hardhat build --build-profile production
npx hardhat test --build-profile production          # expect 77 passing, 0 failing
```

**Rehearse at the current block** (about 5 minutes; nothing touches mainnet):

```bash
CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat run --build-profile production scripts/checks/rehearse-ubi-contribution.ts
# expect: REHEARSAL PASSED: 89 of 89

CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat run --build-profile production scripts/checks/feature-parity-fork.ts
# expect: FEATURE PARITY PASSED: 112 of 112
```

The second one plays the same 33 player actions on V6 and on the upgraded proxy, and requires identical
results apart from the 5% (see "What the rehearsal proved").

**Preflight** (read-only, against forno):

```bash
STEP=preflight DEPLOYER=<the wallet that will deploy> \
  npx hardhat run --build-profile production scripts/release/check-go-live.ts
```

You should see `ALL 12 CHECKS PASSED` (11 without `DEPLOYER`). The checks are: the reviewed build; owner is
`0xcb6f…1838`; proxy runs V6; Safe is 1.5.0, 2 of 3, no modules or guard, owner wallet not a signer; 2 signers
can pay gas; NameService still names the same UBIScheme; current gas price; the owner can pay for step 1;
the deployer holds 1.5× the deploy cost.

On 8 Dec (block 84,788,820) gas was 202.7 gwei, so the deploy (3,418,873 gas) costs ≈ 0.69 CELO. **The owner
wallet held 0.411 CELO, which is enough for step 1 (≈ 0.007 CELO) but not for the deploy.** Deploy from a wallet with ≥ 1.1 CELO, or
top the owner wallet up first. The implementation has no owner and its initializer is disabled, so whoever
deploys it gets no rights over the game.

## Step 1: ownership to the Safe

From the owner wallet `0xcb6f…1838`, on Celo mainnet (chain 42220):

| Field | Value |
|---|---|
| To | `0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6` (the proxy) |
| Value | `0` |
| Data | `0xf2fde38b00000000000000000000000053c12c3f238f41a57282579ac659a1741375c773` |
| Gas | ~34,000 (34,018 in the rehearsal) |

The data is `transferOwnership(address)` (`0xf2fde38b`) followed by the Safe's address padded to 32 bytes.
Before you confirm, check that **the last 40 characters are `53c12c3f238f41a57282579ac659a1741375c773`**.
Ownership moves in one step. If the transaction sends it to a wrong address, it can't be recovered.

In MetaMask: Settings → Advanced → turn on **Show hex data**. Then Send → paste the proxy address → amount
`0` → paste the data into **Hex data** → on the confirmation screen, check the To address and the data → Confirm.
If the proxy's contract page on the explorer has a *Write as proxy* tab, `transferOwnership(newOwner =
0x53C12c3F238F41a57282579aC659A1741375C773)` there sends the same bytes.

**Check:**

```bash
STEP=ownership TX=<tx hash> npx hardhat run --build-profile production scripts/release/check-go-live.ts
# ALL 4 CHECKS PASSED: owner() is the Safe, proxy still V6, the tx emitted OwnershipTransferred(0xcb6f… → Safe)
```

From here, every `onlyOwner` function needs the Safe: upgrades, `setShopPrices`, `setCosmeticPrice`,
`removeCosmeticItem`, `fundTreasury`, `withdrawTreasury`, `setTokens` and `seedLeaderboard`. No server code
on master (f7e541f4, 8 Dec) calls any of them. The manual scripts in `scripts/admin/` that do (`set-shop-prices`,
`seedLeaderboard`, the old upgrade scripts) will revert if they're run with the owner key. G$ that the owner
wallet sends itself, such as referral payouts, is a plain token transfer and isn't affected.

## Step 2: deploy the implementation

```bash
npx hardhat keystore set CELO_PRIVATE_KEY      # the deploying wallet's key (encrypted; skip if already set)
npx hardhat ignition deploy ./ignition/modules/Game2048UbiContributionImpl.ts --network celo --build-profile production
```

Ignition asks you to confirm the network (`celo`, chain 42220): answer `y`. It deploys
`Game2048(ubiRecipient = 0x43d72Ff1…4A1)` and prints
`Game2048UbiContributionImpl#Game2048UbiContribution - 0x…`. That address is **IMPL** for the next steps.
Ignition appends the deployment to `ignition/deployments/chain-42220/`, so commit those changes afterwards.
The rehearsal ran this exact command against a fork node, on a copy of that folder. Ignition kept all 10
earlier entries and added only this one.

The deploy doesn't change anything players see: the proxy keeps running V6 until step 3.

**Check:**

```bash
STEP=deploy IMPL=<IMPL> TX=<deploy tx hash> npx hardhat run --build-profile production scripts/release/check-go-live.ts
# ALL 8 CHECKS PASSED
```

The checks:
- IMPL's code, with immutables zeroed, is the reviewed build (runtime keccak `0x42be5f6f…`).
- The deploy transaction's input is the reviewed creation code (keccak `0x963e1671…`) plus the UBIScheme argument.
- The only immutables are the UBIScheme and IMPL itself, and `ubiRecipient()`/`UBI_CONTRIBUTION_BPS()` read `0x43d7…`/500.
- `initialize` reverts, and the proxy still runs V6.

## Step 3: the Safe upgrades the proxy

**Make the Transaction Builder file.** The script checks IMPL first and refuses to write the file unless IMPL is
exactly the reviewed build paying the UBIScheme:

```bash
ACTION=upgrade IMPL=<IMPL> npx hardhat run --build-profile production scripts/release/make-safe-batch.ts
```

It writes `release/safe/upgrade-to-<IMPL>.json` and prints three things:
- the data: `0x4f1ef286` + IMPL padded to 32 bytes + `…0040` + 32 zero bytes, which is `upgradeToAndCall(IMPL, 0x)`;
- the **Safe transaction hash at nonce 3**, checked against the Safe's own `getTransactionHash`;
- a reminder that a different nonce gives a different hash.

The file can't be made before step 2 because it contains IMPL's address.

**Propose and sign** in Safe{Wallet} (app.safe.global), on the Celo Safe `0x53C1…C773`:
1. Apps → **Transaction Builder** → drag the JSON file onto the page. If it warns about the checksum, the file
   was edited: stop and make it again.
2. The batch has one transaction: To = the proxy, value 0, the data above. Then **Create Batch** → **Send Batch**.
3. On the Safe's confirmation screen, check all of these:
   - To = `0xD551…ceB6`;
   - value 0;
   - the data byte for byte;
   - operation **Call**, not DelegateCall or MultiSend;
   - **nonce 3**;
   - the *safeTxHash* (under advanced details) equals the hash the script printed.

   If any of them differs, don't sign.
4. First signer signs. Second signer opens Transactions → Queue, makes the same checks, then signs and
   **executes**. The executor pays ~80,000 gas, about 0.016 CELO at 202.7 gwei. On 8 Dec the signers held
   0.70 (`0xA536`), 0.56 (`0x0c9a`) and 0.93 (`0x17E3`) CELO, so any of them can execute.

Once a transaction has 2 signatures, **anyone** can execute it. To stop a fully signed transaction that
hasn't run yet, execute a rejection at the same nonce (Queue → Reject).

**Check:**

```bash
STEP=upgrade IMPL=<IMPL> TX=<execution tx hash> npx hardhat run --build-profile production scripts/release/check-go-live.ts
# ALL 7 CHECKS PASSED
```

The checks:
- The proxy's EIP-1967 slot holds IMPL, and the owner is still the Safe.
- Through the proxy, `ubiRecipient()` is the UBIScheme and `UBI_CONTRIBUTION_BPS()` is 500.
- `gDollar()` and `identity()` are unchanged.
- The transaction emitted `ExecutionSuccess` and `Upgraded(IMPL)`.
- Prices, settings, the treasury and 5 real players' fields are identical in the block before and the upgrade block.

The Shop updates itself. It reads `UBI_CONTRIBUTION_BPS` and `ubiRecipient` from the chain, so "incl. … for
UBI" appears on prices without a frontend deploy.

## Step 4: the first paid purchase

Buy the cheapest item, a streak shield for 500 G$, from any player wallet in the app. The Shop should show
"incl. 25 G$ for UBI" before you buy, and "25 G$ of this purchase went to GoodDollar UBI" after.

**Check:**

```bash
STEP=purchase TX=<purchase tx hash> npx hardhat run --build-profile production scripts/release/check-go-live.ts
# ALL 6 CHECKS PASSED
```

The checks:
- The purchase succeeded and emitted exactly one `UbiContribution` event.
- The buyer paid `amountPaid` to the game.
- `contribution = floor(amountPaid × 500 / 10,000)`, and a G$ Transfer of exactly that amount went from the
  game to the recipient in the same transaction.
- The recipient is the UBIScheme that the NameService names at that block.

For a shield: the buyer pays 500 G$, 25 G$ goes to the UBIScheme and the game keeps 475 G$. Don't call the
contributions live until this check passes.

## Step 5: subgraph 3.0.1 and the frontend URL

`subgraph/` is master's V6 subgraph plus the `UbiContribution` handler. The schema only adds to master's:
`totalUbiContributed`, `ubiContributionCount`, `totalUbiUnverified`, `ubiUnverifiedCount` and a
`UbiContribution` entity. Every field the frontend queries is still there: `xp`, `username`, `firstSeen`,
`bestScore`, `gamesPlayed`, `gamesStarted`, `totalGEarned`, `totalGSpent`, `referralCount` and `_meta`.

A contribution counts in `totalUbiContributed` only when the same transaction's receipt has the matching G$
Transfer. Otherwise it lands in `totalUbiUnverified`, so it's visible and never counted silently.

The subgraph doesn't depend on the upgrade: before it, it simply finds no `UbiContribution` events. **You can
deploy it before step 1** so that it has finished syncing from block 69,294,066 by the time of the upgrade.
Only the URL switch below has to wait.

```bash
cd subgraph
npm ci --include=dev                              # --include=dev: with NODE_ENV=production npm skips matchstick-as
npm run codegen && npm run build && npm test     # build ends with START CHECK PASSED; 14 tests pass
goldsky login                                     # interactive, if not logged in
goldsky subgraph list                             # blockslide-leaderboard/3.0.1 must NOT exist yet: never overwrite a deployment
goldsky subgraph deploy blockslide-leaderboard/3.0.1 --path .
```

Don't use `npm run deploy:goldsky`: it deploys to the staging name `blockslide-leaderboard-staging/3.0.0`.

3.0.0 never indexed anything: it failed at its first event (block 69,635,473) because the mapping made a host
call while the module started. 3.0.1 fixes that, and `npm run build` now fails if a build does it again.

**Check (before switching the URL):** query the 3.0.1 endpoint Goldsky printed.

```graphql
{ _meta { block { number } hasIndexingErrors }
  ubiContributions(first: 5, orderBy: blockNumber, orderDirection: desc) {
    id buyer { id } amountPaid contribution recipient transferVerified } }
```

- `_meta.block.number` is at or past the step 4 block, and `hasIndexingErrors` is `false`.
- The step 4 purchase appears with `transferVerified: true`, `contribution` `25000000000000000000` (25 G$) and
  recipient `0x43d72ff1…4a1`.

**Switch the frontend:** Vercel → project → Settings → Environment Variables → `NEXT_PUBLIC_SUBGRAPH_URL`
(Production) = `https://api.goldsky.com/api/public/<project>/subgraphs/blockslide-leaderboard/3.0.1/gn`.
- Store it as a plain variable, **not "Secret"/"Sensitive"**. Secrets are write-only and once hid a stale URL
  for 12 days.
- Write down the current 2.0.0 value first: you'll need it to roll back.
- `NEXT_PUBLIC_*` values are built into the bundle, so **redeploy Production** after saving.

Then open /leaderboard, a profile (it should show the "UBI contributed" card) and /bounty.

The URL switch also moves the leaderboard, profiles, bounties and the verification gate to 3.0.1. Two numbers
will change, and that's expected:
- **G$ Spent:** the live 2.0.0 build predates V6 and misses V6 purchases, so 3.0.1 shows higher totals.
- **gamesStarted:** 2.0.0 doesn't have it, so the verification gate uses the exact on-chain count from 3.0.1.

## Rolling back

Both Safe rollback files are committed and made by the same script, which checks the Safe's own hash. You can
make them again at any time:

```bash
ACTION=rollback-upgrade   npx hardhat run --build-profile production scripts/release/make-safe-batch.ts
ACTION=rollback-ownership npx hardhat run --build-profile production scripts/release/make-safe-batch.ts
# Add NONCE=<n> to print the hash for a later nonce
```

| File (`release/safe/`) | Call (to the proxy, value 0) | Safe tx hash |
|---|---|---|
| `rollback-upgrade-to-V6.json` | `upgradeToAndCall(0x0322…2249, 0x)`: `0x4f1ef286` + `…03225350ad18e2d6aa5ea2ce421fc596357c2249` + `…40` + `0…0` | nonce 4 (right after the upgrade): `0x703403f0b75d363846cfde26cf95cfb91494fb7abe388d7d53a43729ba833665` |
| `rollback-ownership-to-previous-owner.json` | `transferOwnership(0xcb6f…1838)`: `0xf2fde38b000000000000000000000000cb6f72152db12546b21ef0dd5f614ca532531838` | nonce 3 (if the upgrade never happened): `0x2c76dd9ed8f6b80db835d48405e2a2fccf010ca6cdefaec94daf924340e920d4`; nonce 5 (after the upgrade and its rollback): `0xfecf3685fc8c043964e70ab6607f0ddf90194a1d8dab4d335c74f7e4ce87adb5` |

Import them into the Transaction Builder like step 3. Signers compare the data and the hash for the nonce the
Safe shows.

| If this fails | State | What to do |
|---|---|---|
| Step 1 reverts or isn't mined | nothing changed | Fix the cause (gas, wrong network) and send it again. Check that `STEP=ownership` fails first, so you know ownership hasn't moved already. |
| You need the owner wallet back after step 1 | the Safe owns the game | The Safe executes `rollback-ownership-to-previous-owner.json`. Check with `STEP=rollback-ownership TX=…` (2 checks). |
| Step 2 fails, or the command is interrupted | the proxy is untouched | Run the same command again: Ignition resumes from its journal. |
| `STEP=deploy` fails for the deployed address | the proxy is untouched | **Don't upgrade to it.** An implementation the proxy doesn't point to does nothing. Find the cause before deploying again. |
| Step 3: the Safe execution reverts or emits `ExecutionFailure` | the proxy still runs V6 (`STEP=upgrade` fails on the slot) | Investigate. If you won't retry, use Queue → Reject at the same nonce. |
| After step 3, `STEP=upgrade` or `STEP=purchase` fails, or players report a broken Shop | the proxy runs IMPL | The Safe executes `rollback-upgrade-to-V6.json`. Check with `STEP=rollback-upgrade TX=…` (4 checks): the proxy runs V6 and `ubiRecipient()` is gone. |
| Step 5: the subgraph has errors or wrong numbers | the frontend is on 2.0.0 or 3.0.1 | Set `NEXT_PUBLIC_SUBGRAPH_URL` back to the 2.0.0 URL and redeploy Production. The 3.0.1 deployment can stay. |

The rehearsal tested the rollback-upgrade: every field of 5 real players was unchanged, and a purchase after
it worked as before (full price to the contract, nothing to the UBIScheme, no `UbiContribution`). To undo
everything, roll back the upgrade first and then ownership. The rehearsal did them in that order, at nonces 4
and 5.

**G$ already sent to the UBIScheme stays there.** It's GoodDollar's UBI pool and nobody can take it back.

## What the rehearsal proved (8 Dec 2026)

Two complete runs on forks of Celo mainnet, in the order above, on PR #97 merged into master f7e541f4. Each
one ran: ownership → deploy → Safe upgrade from the Transaction Builder file → 5 purchases → recipient →
rollback of the upgrade → rollback of ownership. A third run compared every player feature before and after.

| Run | Fork block | Result |
|---|---|---|
| In-process (`CELO_FORK_URL=… hardhat run …`) | 84,787,459 | **89 of 89** checks passed |
| Fork node, running this runbook's commands exactly (preflight, Ignition deploy, make-safe-batch ×3, check-go-live ×7) | 84,788,567 | **100 of 100** passed; 11 of 11 runbook commands |
| Feature parity (`scripts/checks/feature-parity-fork.ts`): the same 33 player actions on V6, then after steps 1–3 | 84,788,894 | **112 of 112** passed |

The 7 Dec runs (blocks 84,760,278 and 84,760,454) gave the same results.

- **Feature parity.** From one snapshot, the same actions ran on the live V6 and then on the upgraded proxy,
  each at the same fixed timestamp: sessions, scores with milestone rewards and the leaderboard, a 2× boost,
  a shield used up by missed days, undo, cosmetics, an unverified player (XP, no G$), session expiry,
  referrals and usernames. It also ran 14 actions that must revert (wrong seed, no session, too-early expiry,
  taken name, no undo credits, no G$, invalid boost or cosmetic, and others). Every action had the same
  result, the same revert reason and the same game events and G$ transfers in both runs. Every player field,
  the leaderboard, usernames, cosmetics and prices ended the same. The only differences were one
  `UbiContribution` per purchase and its transfer of exactly 5% to the UBIScheme: 130 G$ of 2,600 G$. The
  game's G$ balance was lower, and the UBIScheme's higher, by exactly that amount.

- Each Safe step was executed by 2 of the Safe's real signer addresses, impersonated on the fork: one approved
  the hash on-chain (`approveHash`) and the other executed it. Safe{Wallet} collects off-chain signatures
  instead, which is equally valid. The hash the script computes matched the Safe's own `getTransactionHash` at
  nonces 3, 4 and 5.
- 5 purchases, one of each item type (shield 500, 2× boost 1,500, 5× boost 4,000, undo 100, cosmetic #1 150 G$),
  cost 6,250 G$ in total. Exactly **312.5 G$, 5%**, reached the UBIScheme, the contract kept 5,937.5 G$, and every
  purchase emitted one `UbiContribution` that matches its G$ Transfer.
- The upgrade left 5 real players' XP, streaks, shields, undo credits, usernames, boosts, scores, milestones,
  referrals, sessions and cosmetics unchanged. Prices, the cosmetic catalog, the treasury, the leaderboard,
  `gDollar` and `identity` were unchanged too.
- Fork-only edits: the impersonated accounts were given CELO for gas.

To run the node variant yourself (Hardhat 3.8.0 ignores `hardhat node --fork`, hence the extra config):

```bash
CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat --config hardhat.celo-fork.config.ts node --network celoFork --build-profile production
NODE_MODE=1 npx hardhat run --network localhost --build-profile production scripts/checks/rehearse-ubi-contribution.ts
```

**Transient storage.** The new `nonReentrant` (OpenZeppelin ReentrancyGuardTransient) uses TSTORE and TLOAD,
which the live V6 never used. A Hardhat fork can't prove Celo supports them, because Hardhat runs a fork on its
own EVM. So `scripts/checks/check-transient-storage.ts` checks on Celo's own nodes, forno and Ankr, with
read-only calls. It passed 12 of 12:
- TSTORE→TLOAD returns the stored value, and an undefined opcode is rejected (the control).
- Run against the live proxy with the new code substituted (a state override, nothing written), a real
  shield purchase succeeds on both nodes.
- On Ankr's `eth_simulateV1`, it pays exactly 500 G$ in and 25 G$ to the UBIScheme.

## Approvals

This runbook covers execution only. On the release tracker (last updated 21 Nov), approvals 1, 2, 3 and 5
were still open, along with a named owner for G$ monitoring (G-D3). Approval 1 is economics, 2 is GoodDollar's
confirmation of the recipient, and 3 is the G-A2 reentrancy risk, which is the contract owner's decision. The
21 Nov sequence merges the PR only after the upgrade is confirmed on-chain.
