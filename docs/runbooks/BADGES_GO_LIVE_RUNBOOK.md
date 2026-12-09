# Achievement badges go-live runbook

After this release, players claim soulbound badges on their profile: First 2048, 7-Day Streak, 30-Day
Streak, and Race Top 10 per race (design: [ACHIEVEMENT_BADGES.md](../design/ACHIEVEMENT_BADGES.md)). The game
contract doesn't change. Gas figures are from the fork rehearsal at block 84,939,392. Each step has a read-only check; don't start the next step until it prints
`ALL n CHECKS PASSED`.

| # | What | Who | Typical gas |
|---|---|---|---|
| 0 | Build, tests, fork rehearsal, preflight | nobody (read-only) | none |
| 1 | Deploy `BlockSlideBadges` | any wallet with a little CELO (`STEP=preflight` computes how much); it gets no rights | 1,834,693 |
| 2 | Verify the source on Celoscan, Blockscout and Sourcify | anyone; no wallet needed | none |
| 3 | Turn the profile section on (`BADGES_ADDRESS`) | a reviewed PR to master (auto-deploys) | none |
| 4 | Per race: publish the list, then the Safe calls `setRaceRoot` | the Safe: 2 of 3 sign, 1 executes | ~90,000 |
| – | A player claims | the player | ~60,000 (race badge ~54,000) |

## Addresses

| | |
|---|---|
| Game2048 proxy (the badges read `bestTile` and `streakCount` from it) | `0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6` |
| Owner of the badges contract: team Safe (SafeL2 1.5.0, 2 of 3) | `0x53C12c3F238F41a57282579aC659A1741375C773` |
| Metadata base (served from `frontend/public/badges/metadata/`) | `https://blockslide.app/badges/metadata/` |

The constructor sets the Safe as owner, so the deploying wallet never holds any power over the contract.

## 0. Before you start

Use a checkout of master that includes this PR, after `npm ci --include=dev`. Always pass
`--build-profile production`: the checks compare your build with the reviewed build hashes in
`scripts/release/badgesGoLive.ts`.

```bash
npx hardhat build --build-profile production
npx hardhat test --build-profile production        # expect 115 passing (101 solidity, 14 nodejs), 0 failing
forge test --match-path contracts/BlockSlideBadges.t.sol   # optional, Foundry: 32 passed, 1,000 fuzz runs each

CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat run --build-profile production scripts/checks/rehearse-badges.ts
# expect: REHEARSAL PASSED: 35 of 35   (a few minutes; nothing touches mainnet)

STEP=preflight DEPLOYER=<your deploy wallet> npx hardhat run --build-profile production scripts/release/check-badges.ts
```

The rehearsal runs the whole release on a fork of Celo mainnet:
- it deploys against the live proxy and Safe;
- the real 2048 wallet claims First 2048;
- wallets below the thresholds are refused;
- the real Safe signers open a race from a Transaction Builder file, a listed wallet claims, and the race is closed again.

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
- the metadata URLs are right;
- `isEligible` matches the game for three real wallets;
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

## 3. Turn the profile section on

One-line PR: set `BADGES_ADDRESS` in `frontend/src/lib/constants.ts` to the checked address, and update the
test in `frontend/src/lib/badges.test.ts` that pins it to `null`. A master merge deploys to Production. Then:

- `https://blockslide.app/badges/metadata/1.json` returns the First 2048 metadata, and its image loads.
- The 2048 wallet `0xc02BD526324E2A7630B4d0Bec1b59D1394A44BbB` signed in on its own profile sees **Claim** on
  First 2048. Its own claim is the first real one. Anyone else's profile shows "Not earned yet" or "Earned",
  never a button.

## 4. Open a race's badges (per race)

1. **Decide the list** (design decision 1): at most 10 wallets, as a JSON array.
2. **Build and publish it**, in a PR:
   ```bash
   RACE=4 LIST=race-4-top10.json TITLE="Season 5 Leaderboard Race" npx hardhat run scripts/badges/race-root.ts
   ```
   This writes `frontend/public/badges/races/4.json` (root and proofs) and `.../metadata/1004.json`. In the
   same PR, add `{ raceId: 4, bountyId: "bounty-4", title: "Season 5 Leaderboard Race" }` to
   `frontend/src/config/badges.ts`. Merge it. Until the Safe sets the root the app offers no claim, so this
   order is safe.
3. **Make the Safe file** (read-only; prints the calldata and the Safe transaction hash):
   ```bash
   ACTION=set-race-root BADGES=$BADGES RACE=4 npx hardhat run --build-profile production scripts/release/make-badges-safe-batch.ts
   ```
4. **Safe signers:**
   - Safe{Wallet} → Apps → Transaction Builder → drag in `release/safe/badges-set-race-root-4.json`;
   - check that the hash on screen equals the printed one;
   - 2 sign, 1 executes.
5. **Check:**
   ```bash
   STEP=race BADGES=$BADGES RACE=4 TX=<Safe execution tx> npx hardhat run --build-profile production scripts/release/check-badges.ts
   ```
   It confirms the root on-chain equals the published file, and that every listed wallet can claim
   (simulated from that wallet).

To fix a wrong list: rebuild with `FORCE=1`, merge, and make a new `set-race-root` file. Wallets that already
claimed keep their badge.

## Stopping or rolling back

| Problem | Action |
|---|---|
| Hide the feature | PR setting `BADGES_ADDRESS` back to `null`. The contract stays; nothing is lost. |
| Stop one race's claims | `ACTION=close-race BADGES=$BADGES RACE=<id>` → Safe signs → `raceRoot` is 0. |
| Bad metadata host | The Safe calls `setMetadataBase(<new base>)`. |
| A contract bug | The contract can't be paused or upgraded. Deploy a fixed contract, point `BADGES_ADDRESS` at it, and close the old contract's races. Badges 1–3 stay claimable on the old contract. |

Claims of badges 1–3 can't be switched off on-chain: that is the design (no owner can block or revoke a badge).

## Release record

| | Value |
|---|---|
| Deploy transaction | |
| `BlockSlideBadges` address | |
| `STEP=deploy` check | |
| Celoscan / Blockscout / Sourcify | |
| `BADGES_ADDRESS` PR | |
| Race 4 root / Safe tx | |
