# Achievement badges go-live runbook

After this release, players claim soulbound badges on their profile (design:
[ACHIEVEMENT_BADGES.md](../design/ACHIEVEMENT_BADGES.md)):

- **Tiles:** First Game, Reached 512, Reached 1024, First 2048.
- **Streaks:** 3, 7 and 30 days.
- **Community:** First UBI Contribution, and Race Top 10 per race.

The game contract doesn't change. Gas figures are from the fork rehearsal at block 84,941,373. Each step has
a read-only check; don't start the next step until it prints `ALL n CHECKS PASSED`.

| # | What | Who | Typical gas |
|---|---|---|---|
| 0 | Build, tests, fork rehearsal; this PR merged; metadata live; preflight | nobody (read-only) | none |
| 1 | Deploy `BlockSlideBadges` | any wallet with a little CELO (`STEP=preflight` computes how much); it gets no rights | 1,973,982 |
| 2 | Verify the source on Celoscan, Blockscout and Sourcify | anyone; no wallet needed | none |
| 3 | Turn the profile section on (`BADGES_ADDRESS`) | a reviewed PR to master (auto-deploys) | none |
| 4 | Per race: build the list, **you review it**, publish it, then the Safe calls `setRaceRoot` | the Safe: 2 of 3 sign, 1 executes | ~89,000 |
| 5 | UBI contributors, **every week** that has new contributors: same flow, `setUbiContributorRoot` | the Safe | ~88,000 |
| – | A player claims | the player | ~60,000 (UBI ~57,000, race ~54,000) |

## Addresses

| | |
|---|---|
| Game2048 proxy (the badges read `bestTile` and `streakCount` from it) | `0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6` |
| Owner of the badges contract: team Safe (SafeL2 1.5.0, 2 of 3) | `0x53C12c3F238F41a57282579aC659A1741375C773` |
| Metadata base (served from `frontend/public/badges/metadata/`) | `https://blockslide.app/badges/metadata/` |
| UBI upgrade block (contributor lists start here) | 84,919,897 |

The constructor sets the Safe as owner, so the deploying wallet never holds any power over the contract.

## 0. Before you start

Use a checkout of master that includes this PR, after `npm ci --include=dev` (in the root and in
`frontend/`). Always pass `--build-profile production`: the checks compare your build with the reviewed
build hashes in `scripts/release/badgesGoLive.ts`.

```bash
npx hardhat build --build-profile production
npx hardhat test --build-profile production        # expect 129 passing (111 solidity, 18 nodejs), 0 failing
forge test --match-path contracts/BlockSlideBadges.t.sol   # optional, Foundry: 42 passed, 1,000 fuzz runs each
(cd frontend && npx vitest run src/lib/badges.test.ts)      # 27 passed

CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat run --build-profile production scripts/checks/rehearse-badges.ts
# expect: REHEARSAL PASSED: 111 of 111   (a few minutes; nothing touches mainnet)
```

The rehearsal runs the whole release on a fork of Celo mainnet:
- It deploys against the live proxy and Safe.
- For every game badge, each sample wallet the game says qualifies claims it once; the others are refused.
- The real Safe signers open a race from a Transaction Builder file, a listed wallet claims, and the race
  is closed.
- The UBI list is built from the real `UbiContribution` events; the Safe opens it, a contributor claims,
  the Safe extends it with a longer list, and closes it.

Once this PR is merged and Vercel has deployed it, check that wallets and explorers can read the metadata,
then run the preflight:

```bash
STEP=metadata npx hardhat run --build-profile production scripts/release/check-badges.ts
STEP=preflight DEPLOYER=<your deploy wallet> npx hardhat run --build-profile production scripts/release/check-badges.ts
```

`STEP=metadata` (also part of preflight) fetches `https://blockslide.app/badges/metadata/1.json` … `8.json`
and `collection.json`. Each must be JSON with a name and a `.png` image that loads as `image/png`. Before
the merge it fails with 404s; that's expected.

## 1. Deploy

```bash
cd <your master checkout>
read -rs CELO_PRIVATE_KEY; export CELO_PRIVATE_KEY     # paste the deploy key, then Enter (not echoed)
npx hardhat ignition deploy ./ignition/modules/BlockSlideBadges.ts --network celo --build-profile production
unset CELO_PRIVATE_KEY
```

Read the address and the deploy transaction from Ignition's records:

```bash
BADGES=$(node -e 'console.log(require("./ignition/deployments/chain-42220/deployed_addresses.json")["BlockSlideBadges#BlockSlideBadges"])')
TX=$(node -e 'const l=require("fs").readFileSync("ignition/deployments/chain-42220/journal.jsonl","utf8").trim().split("\n").map(JSON.parse);const c=l.reverse().find(e=>e.futureId==="BlockSlideBadges#BlockSlideBadges"&&e.type==="TRANSACTION_CONFIRM");console.log(c.hash)')
echo $BADGES $TX
STEP=deploy BADGES=$BADGES TX=$TX npx hardhat run --build-profile production scripts/release/check-badges.ts
```

This prints `ALL n CHECKS PASSED` when:
- the deployed code is the reviewed build, and its one immutable is the proxy;
- `owner()` is the Safe and `game()` is the proxy;
- the metadata URLs (`uri(1)`, `uri(8)`, `uri(1004)`, `contractURI()`) are right;
- `isEligible` matches the game's getters for six real wallets and all seven game badges;
- no list is open yet (`ubiContributorRoot()` is 0);
- ownership went from 0x0 straight to the Safe in the deploy transaction.

Commit the new entries under `ignition/deployments/chain-42220/` (they are the deployment record).

## 2. Verify the source (Celoscan, Blockscout, Sourcify)

Use the `celoReadOnly` network: it has no account, so verifying never asks for the deploy key. Celoscan uses
Etherscan's V2 API: one Etherscan API key (etherscan.io → API Keys) covers Celo.

```bash
ARGS="0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6 0x53C12c3F238F41a57282579aC659A1741375C773 https://blockslide.app/badges/metadata/"
read -rs ETHERSCAN_API_KEY; export ETHERSCAN_API_KEY
npx hardhat verify etherscan  --network celoReadOnly --build-profile production $BADGES $ARGS   # Celoscan
npx hardhat verify blockscout --network celoReadOnly --build-profile production $BADGES $ARGS   # celo.blockscout.com
npx hardhat verify sourcify   --network celoReadOnly --build-profile production $BADGES $ARGS
unset ETHERSCAN_API_KEY
```

(`npx hardhat verify --network celoReadOnly --build-profile production $BADGES $ARGS` runs all three.) Don't
use `hardhat ignition verify chain-42220`: it would also try the older Game2048 deployments in that folder.

Then check by hand on `https://celoscan.io/address/<BADGES>#code`:
- "Contract Source Code Verified";
- compiler v0.8.28, optimization Yes with 200 runs;
- the constructor arguments decode to the proxy, the Safe and the metadata base;
- under "Read Contract", `owner` is the Safe and `name` is "BlockSlide Badges".

Badge images appear on Celoscan's and Blockscout's token pages once a badge has been claimed and the
explorer has fetched its metadata. That can take a while after the first claim, and it's on their side.

## 3. Turn the profile section on

One-line PR: set `BADGES_ADDRESS` in `frontend/src/lib/constants.ts` to the checked address, and update the
test in `frontend/src/lib/badges.test.ts` that pins it to `null`. A master merge deploys to Production. Then:

- The 2048 wallet `0xc02BD526324E2A7630B4d0Bec1b59D1394A44BbB`, signed in on its own profile, sees **Claim**
  on First Game, Reached 512, Reached 1024 and First 2048. Its own claims are the first real ones.
- Anyone else's profile shows "Not earned yet" or "Earned", never a button.

## 4. Open a race's badges (per race)

The list is the top 10 by race XP among players who were GoodDollar-verified at the race's final block,
excluding team and admin wallets, from the race's confirmed final standings (decided 9 Dec 2026; verification
at the final block decided 10 Dec 2026). The Safe sets a root only after you have reviewed the list.

**Season 5 (race 4): steps 1–3 are done in this PR.** The list was approved on 10 Dec 2026 and is
committed as `release/badges/race-4-list.json`. The proof file `frontend/public/badges/races/4.json`,
`metadata/1004.json` and the `BADGE_RACES` entry are also in this PR. After the badges are deployed, start
at step 4. The transaction is prepared below ("Prepared Safe transaction: race 4 root").

1. **Build the list for review** (read-only):
   ```bash
   cd frontend
   LIST_KIND=race RACE=4 SUBGRAPH_URL=<the app's NEXT_PUBLIC_SUBGRAPH_URL> npx vite-node scripts/badge-lists.ts
   cd ..
   ```
   - **Refusals:** it refuses a race that hasn't ended, or whose winners aren't confirmed
     (`confirmedWinners` in `config/bounties.ts`).
   - **Cross-check:** it stops if its standings don't match the winners published on blockslide.app.
   - **Verification:** `isWhitelisted` is read at the race's final block (the end snapshot block), on `RPC`
     (default forno) and `CHECK_RPC` (default Ankr). It stops if the two disagree or can't read. Both RPCs
     must serve historical state: forno, Ankr and dRPC do (checked 10 Dec 2026); 1rpc.io doesn't.
   - **Paid winners:** it prints the race's `confirmedWinners` next to the list's first places, `MATCH` or
     `DIFFERENT`. A difference doesn't stop it: a race's prize rules can be stricter than the badge rule.
     For Season 5, the prize also needed 10+ paid Shop purchases, so Champee_01 (#2 by race XP, verified,
     4 purchases) is on the badge list between the paid winners. Note any difference in the review.
   - **Output:** it prints every listed wallet with its rank and race XP, and every wallet it skipped with
     the reason (team wallet, or not verified at the final block), with each wallet's verification today
     for information. It writes `release/badges/race-4-list.json`.
   - **Extra exclusions:** to leave out another wallet, rerun with `EXCLUDE=0x…,0x…`.
2. **Review it.** This is the approval: the root that the Safe signs is built from exactly this file.
3. **Build and publish it**, in a PR:
   ```bash
   RACE=4 LIST=release/badges/race-4-list.json npx hardhat run scripts/badges/race-root.ts
   ```
   - This writes `frontend/public/badges/races/4.json` (root and proofs) and `.../metadata/1004.json`.
   - In the same PR, add `{ raceId: 4, bountyId: "bounty-4", title: "Season 5 Leaderboard Race" }` to
     `frontend/src/config/badges.ts`, and commit the reviewed list file as the record.
   - Merge it. Until the Safe sets the root the app offers no claim, so this order is safe.
4. **Make the Safe file** (read-only; prints the calldata and the Safe transaction hash):
   ```bash
   ACTION=set-race-root BADGES=$BADGES RACE=4 npx hardhat run --build-profile production scripts/release/make-badges-safe-batch.ts
   ```
5. **Safe signers:**
   - Safe{Wallet} → Apps → Transaction Builder → drag in `release/safe/badges-set-race-root-4.json`;
   - check that the hash on screen equals the printed one;
   - 2 sign, 1 executes.
6. **Check:**
   ```bash
   STEP=race BADGES=$BADGES RACE=4 TX=<Safe execution tx> npx hardhat run --build-profile production scripts/release/check-badges.ts
   ```
   It confirms that:
   - the root on-chain equals the published file;
   - `1004.json` is served;
   - every listed wallet can claim (simulated from that wallet).

### Prepared Safe transaction: race 4 root

The Safe file is made only after the deployment (step 4), because it needs the `BlockSlideBadges` address
and the Safe's nonce at that time. Everything else is fixed by the approved list, so signers can compare
against these values now:

| | Value |
|---|---|
| Call | `setRaceRoot(4, root)` on `BlockSlideBadges` (`to` = the deployed address; value 0) |
| Root | `0xe32472e45b9f255a50a04f9470b0f013551940450d81fac12a8ba8f79c2b6191` |
| Calldata | `0xffe5d3fb0000000000000000000000000000000000000000000000000000000000000004e32472e45b9f255a50a04f9470b0f013551940450d81fac12a8ba8f79c2b6191` |
| Wallets (10) | 1234 `0x00C8…26C7`, Champee_01 `0x2287…56f4`, Boloooo `0xD8BC…D247`, xthehacker `0xF0CE…F781`, Nazy `0xCd60…778c`, Tems `0xAA5E…DFe8`, Spice23 `0x613E…B65c`, Fresh_47 `0xfF19…C575`, Jo_Ed `0x3255…E535`, landlord893 `0xBCf6…970A` |
| Checked 10 Dec 2026 | All 10 proofs reach the root, recomputed outside the repo's builder. On a local chain all 10 wallets claimed badge 1004 against this root, and an unlisted wallet was refused. `badges.test.ts` pins the root and the 10 wallets. |

After the deployment:
1. Run step 4 with `BADGES=<deployed address> RACE=4`.
2. The printed `data` must equal the calldata above, and the printed root the root above.
3. Then continue with steps 5–6.

To fix a wrong list: rebuild with `FORCE=1`, merge, and make a new `set-race-root` file. Wallets that already
claimed keep their badge.

## 5. First UBI contribution: the weekly round

### How a new contributor gets the badge

The game contract keeps no per-player record of UBI contributions, so this badge is claimed with a
Merkle proof against a list the Safe sets (`ubiContributorRoot`). New contributors are added once a week:

1. **A player buys anything in the Shop.** 5% goes to GoodDollar UBI and the game emits `UbiContribution`.
   On their profile the badge says the contributor list is updated weekly and they can claim after the
   next update.
2. **Once a week (proposed: Monday), the team runs the round below.** The list is rebuilt from the UBI
   upgrade block to now, so it is cumulative: it holds every contributor so far, minus team wallets.
3. **The Safe sets the new root.** From then on, every wallet on the list sees **Claim** on its profile.
   - New contributors can claim.
   - Earlier contributors who haven't claimed yet still can: their proof is in the new file.
   - Wallets that already claimed keep their badge, and the contract refuses a second claim.

So a contributor waits at most about a week, plus the time the signers take. A week with no new
contributors needs nothing: the root builder says so and writes nothing.

**The gap during a round.** The profile offers the claim only when the published file's root equals the
root on-chain. Between the merge of the new file and the Safe's execution, the two differ, so the profile
hides this badge's claim for everyone. Nobody can send a failing transaction, and nothing is lost. To keep
the gap short, collect the two signatures before merging, then execute as soon as the deploy is live (steps
4–6 below).

### The round (each week)

1. **Build the list for review** (read-only):
   ```bash
   cd frontend && LIST_KIND=ubi npx vite-node scripts/badge-lists.ts && cd ..
   ```
   - **Source:** it reads every `UbiContribution` from block 84,919,897 to now. It reads the RPC twice per
     chunk and merges, and cross-checks Blockscout (it prints both counts).
   - **Exclusions:** it leaves out team wallets (decided 10 Dec 2026).
   - **Output:** `release/badges/ubi-contributors-list.json`.
   - **Empty list:** if the list is empty, stop here: there's nothing to set.
2. **Review it.** Compare it with last week's list: the new wallets are the ones you approve this week.
3. **Build the file:**
   ```bash
   LIST=release/badges/ubi-contributors-list.json npx hardhat run scripts/badges/ubi-root.ts
   ```
   - **Writes:** `frontend/public/badges/lists/ubi-contributors.json`. It prints how many wallets are new.
   - **No new wallets:** it writes nothing and says to skip the round (no PR, no Safe transaction).
   - **Dropped wallets:** it refuses a list that drops a wallet already published, unless `FORCE=1` (only
     for a wrong entry the Safe never set).
   - Open a PR with the file and the reviewed list as the record. **Don't merge yet.**
4. **Make the Safe file** from the PR's file (read-only):
   ```bash
   ACTION=set-ubi-root BADGES=$BADGES npx hardhat run --build-profile production scripts/release/make-badges-safe-batch.ts
   ```
5. **Safe signers:** import `release/safe/badges-set-ubi-root.json`, compare the hash, and 2 sign. **Don't
   execute yet.**
6. **Merge the PR, wait for the deploy, then execute** the Safe transaction.
7. **Check:**
   ```bash
   STEP=ubi BADGES=$BADGES TX=<Safe execution tx> npx hardhat run --build-profile production scripts/release/check-badges.ts
   ```
8. **Record the round** in the table at the end of this runbook.

## Stopping or rolling back

| Problem | Action |
|---|---|
| Hide the feature | PR setting `BADGES_ADDRESS` back to `null`. The contract stays; nothing is lost. |
| Stop one race's claims | `ACTION=close-race BADGES=$BADGES RACE=<id>` → Safe signs → `raceRoot` is 0. |
| Stop UBI contributor claims | `ACTION=close-ubi BADGES=$BADGES` → Safe signs → `ubiContributorRoot` is 0. |
| Bad metadata host | The Safe calls `setMetadataBase(<new base>)`. |
| A contract bug | The contract can't be paused or upgraded. Deploy a fixed contract, point `BADGES_ADDRESS` at it, and close the old contract's lists. Badges 1–7 stay claimable on the old contract. |

Claims of badges 1–7 can't be switched off on-chain: that is the design (no owner can block or revoke a
badge).

## Release record

| | Value |
|---|---|
| This PR merged / `STEP=metadata` passed | |
| Deploy transaction | |
| `BlockSlideBadges` address | |
| `STEP=deploy` check | |
| Celoscan / Blockscout / Sourcify | |
| `BADGES_ADDRESS` PR | |
| Race 4: list reviewed by / root / Safe tx | approved by the product owner 10 Dec 2026 / `0xe324…6191` / |

### UBI contributor rounds (one row per week with new contributors)

| Week of | Reviewed by | Wallets (new) | Listed through block | Root | Safe tx |
|---|---|---|---|---|---|
| | | | | | |
