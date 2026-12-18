# Achievement badges: design

Status: implemented on `feat/achievement-badges`; **not deployed**. Deploying, setting list roots and
turning the profile section on are owner actions in [the runbook](../runbooks/BADGES_GO_LIVE_RUNBOOK.md).

## What players get

Nine badge tiles on the profile. Each badge is a soulbound ERC-1155 token on Celo that the player claims
from their own wallet, at most once per wallet:

| Group | Badge | Token id | Rule, checked at claim time |
|---|---|---|---|
| Tiles | First game | 1 | `Game2048.bestTile(player) > 0`: a submitted game (every submission records a tile ≥ 2) |
| Tiles | Reached 512 | 2 | `bestTile >= 512` |
| Tiles | Reached 1024 | 3 | `bestTile >= 1024` |
| Tiles | First 2048 | 4 | `bestTile >= 2048` |
| Retired | (3-day, 7-day, 30-day streak) | 5, 6, 7 | Retired before any mint. Streak badges are minted by `BlockSlideStreakBadges` (a separate contract, ids 3/7/14/30 there), so one badge can never come from two contracts. Ids 5–7 are never reused here. |
| Community | First UBI contribution | 8 | the wallet is on the contributor list whose Merkle root the team Safe set |
| Community | Race top 10 | 1000 + raceId | the wallet is on that race's list, whose Merkle root the team Safe set |

Ids follow the profile's order, so wallets and explorers that sort by id show the collection in the same
order. Each race gets its own badge (Season 5 Race = race 4 = token 1004), so a player who places in two
races holds two race badges. "One per wallet per badge" holds for every token id.

## Contract: `BlockSlideBadges`

`contracts/BlockSlideBadges.sol`. OpenZeppelin 5.6 `ERC1155` + `Ownable`, compiled with the project's
`production` profile (solc 0.8.28, optimizer 200 runs, the same settings as Game2048). Runtime size
8,277 bytes.

- **Owner:** the team Safe `0x53C12c3F238F41a57282579aC659A1741375C773`, set in the constructor. The
  deployer wallet never owns it, so there's no ownership transfer to do.
- **Not upgradeable.** It holds no funds, and the rules are fixed at deployment. A future badge with a new
  on-chain rule (e.g. a 4096 tile) ships as a second contract, which the profile can read alongside this
  one. List badges need no new code: the Safe sets roots.
- **Game reference:** `game` is immutable and points at the Game2048 **proxy**
  `0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6`. It reads only `bestTile(address)` and
  `streakCount(address)`, which every implementation since V1 has exposed with the same meaning. The
  constructor calls both once, so deploying against the wrong address fails instead of producing a
  contract whose claims always revert. **Any future game upgrade (Phase 3 included) must keep both getters
  and their meaning.**
- **Claims:** `claim(badgeId)` for ids 1–7, `claimUbiContributor(proof)` for id 8, and
  `claimRace(raceId, proof)` for races. All three mint to `msg.sender` only. Nobody, the owner included,
  can mint to someone else or take a badge back.
- **Soulbound:** `_update` reverts with `Soulbound()` for any movement that isn't a mint, so transfers,
  batch transfers and burns are impossible. `setApprovalForAll` reverts too, since an approval could never
  be used.
- **Owner actions (Safe):**
  - `setRaceRoot(raceId, root)` and `setUbiContributorRoot(root)` open a list, replace it (to fix a race
    list, or to extend the contributor list), or close it with zero. Badges already claimed stay.
  - `setMetadataBase(base)`.
- **Views for the app:**
  - `isEligible(player, id)` for ids 1–7. It is the contract's own rule, so the app never re-implements a
    threshold. It reverts for 8 and race ids.
  - `hasBadge`, `raceRoot`, `ubiContributorRoot`, `raceLeaf`, `ubiContributorLeaf`, `raceBadgeId`.
  - `name()` / `symbol()`, so explorers show a name.
- **Events:** the standard `TransferSingle` on mint, plus `BadgeClaimed(player, badgeId)`,
  `RaceRootSet(raceId, root)`, `UbiContributorRootSet(root)` and `MetadataBaseSet(base)`.

### Why First UBI contribution uses a list

Game2048 keeps no per-player record of UBI contributions. The upgrade that went live at block 84,919,897
(9 Dec 2026, 12:50 UTC) only emits `UbiContribution(buyer, …)` events. The badge therefore can't be read
on-chain, and uses a Merkle root the Safe sets, as the request allowed:

- `frontend/scripts/badge-lists.ts LIST_KIND=ubi` reads every `UbiContribution` since that block. It reads
  the RPC in chunks, each chunk twice and merged, and cross-checks with Blockscout. It leaves out team
  wallets and writes the list for review.
- The list only grows (a contribution can't be undone). `scripts/badges/ubi-root.ts` refuses a list that
  drops a published wallet unless `FORCE=1`.
- Each update is one Safe transaction (~88,000 gas). New contributors can claim after the next update, and
  the profile says so on the locked tile.
- If Phase 3's game upgrade adds a per-player contribution record, a later badge contract could read it
  directly. This contract can't (its game interface is fixed).

### List Merkle formats

| List | Leaf | OpenZeppelin `StandardMerkleTree` encoding |
|---|---|---|
| Race | `keccak256(bytes.concat(keccak256(abi.encode(address player, uint32 raceId))))` | `["address", "uint32"]` |
| UBI contributors | `keccak256(bytes.concat(keccak256(abi.encode(address player))))` | `["address"]` |

- Leaves are double-hashed, so a leaf can never be mistaken for an inner node. Inner nodes use sorted-pair
  hashing (`MerkleProof.verify`).
- The race id is in the race leaf, so a proof for one race is useless for another.
- The two leaf kinds hash 64-byte and 32-byte inputs, so a race proof never opens the UBI badge or the
  reverse. The fuzz tests set the same root for both and check this.
- `scripts/badges/badgeTrees.ts` builds both trees. `race-root.ts` and `ubi-root.ts` write
  `frontend/public/badges/races/<raceId>.json` and `frontend/public/badges/lists/ubi-contributors.json`
  (root and each wallet's proof). The app offers a claim only when the file's root equals the on-chain
  root.

### Who is on a list (decided 9 Dec 2026)

- **Race top 10:** the top 10 by race XP among players GoodDollar-verified at the race's final block,
  excluding team and admin wallets, taken from the race's confirmed final standings. The Safe sets each root only after the list is
  reviewed. `frontend/scripts/badge-lists.ts LIST_KIND=race RACE=<n>` builds it:
  - **Standings:** subgraph XP at the race's start and end blocks, ranked exactly as `/api/bounties` ranks
    them (race XP, then first seen, then address).
  - **Confirmed and final:** refused unless the race has ended and, for a race with rules, its
    `confirmedWinners` are set.
  - **Cross-check:** stops if the live site's published winners aren't at the same places with the same
    XP.
  - **Selection:** walks the standings in rank order. It skips team wallets and wallets that fail
    `Identity.isWhitelisted` at the race's final block (read on two RPCs that must agree), and stops without
    writing if a verification can't be read.
  - **Paid winners:** prints the race's `confirmedWinners` beside the list's first places. A difference is
    reported, not corrected: a race's prize rules can be stricter than the badge rule (Season 5's prize also
    needed 10+ paid Shop purchases).
  - **Team wallets:**
    - the owner wallets in `config/admins.ts`;
    - the prize Safe;
    - the funding wallet;
    - the Safe's current signers, read on-chain;
    - any `EXCLUDE` given at review.
- **First UBI contribution:** every wallet with a `UbiContribution` event since block 84,919,897, minus the
  same team wallets. The list is rebuilt weekly and is cumulative; each week with new contributors, the Safe
  sets the new root (runbook step 5). Earlier contributors' proofs stay valid in the new file, and claimed
  badges stay.
- **Publication:** a published race file lists ten wallets. That adds little exposure: the bounty page's
  usernames already resolve to wallets on profile pages, and every claim is public on-chain.

### Metadata, wallets and explorers

- `uri(id)` = `metadataBase + id + ".json"`, and `contractURI()` = `metadataBase + "collection.json"`.
- The base is `https://blockslide.app/badges/metadata/`, served from `frontend/public/badges/metadata/`.
- Each metadata file has `name`, `description`, `image`, `external_url` and `attributes`.
- `image` is a **512×512 PNG** under `https://blockslide.app/badges/img/`. Not every wallet or explorer
  renders SVG, and PNG avoids font differences. The app's own tiles use the SVG next to each PNG.
- Checked on a local production build (`next start`): every metadata file (1–8 and collection) is served
  as `application/json`, and every image it names as `image/png`.
- The live site serves `public/` files with `Access-Control-Allow-Origin: *` and no
  `Cross-Origin-Resource-Policy`, so other sites can fetch and embed them.
- The URLs return 404 today because this branch isn't merged. Runbook step 3 checks them on the live site
  before the deploy.

### What the rules mean, measured on Celo (block 84,940,653, 9 Dec 2026)

Read for all 1,101 players of the live subgraph (`blockslide-leaderboard/2.0.0`):

| Badge | Wallets that qualify today |
|---|---|
| First game | 652 |
| Reached 512 | 44 |
| Reached 1024 | 7 |
| First 2048 | 1 (`0xc02B…4BbB`) |
| First UBI contribution | 0 (the only contribution so far is the team wallet's, which is excluded) |

- **First game:** the 449 players with `bestTile` 0 never submitted a score. Every wallet with a best tile
  also has a streak, and the reverse, so "a submitted game" reads the same from either getter.
- **`bestTile`** has existed since the first contract version. It agrees with the game's own 2048 reward
  flag for every player.
- **`streakCount`** is the streak as of the player's last submitted game. It doesn't decay with time: it
  resets to 1 at the next game after a missed day, unless a Streak Shield covers the gap (shield-covered
  days count, as they do in the game). So `streakCount >= 7` means the player reached a 7-day run and
  hasn't broken it since.
- **Past streaks lose nobody a badge.** All 5,290 `StreakUpdated` events were read from Blockscout, and
  the subgraph counts exactly 5,290 score submissions. Only the team's own wallet ever reached 7 (peak 9,
  August 2026). Nobody has ever reached 30.

## Profile: "Badges" section

`frontend/src/components/BadgesCard.tsx`, shown on every profile between the stat cards and the run
history:

- **Groups:** six tiles under two headings: Tiles (First Game, 512, 1024, 2048) and Community (First UBI
  Contribution, Race Top 10). Streak badges are not on this card; they come from BlockSlideStreakBadges.
- **On the player's own profile,** a tile is one of:
  - **Earned**;
  - **Claim** (eligible, not yet claimed);
  - locked, with progress toward that badge's own target, e.g. "Best tile 256 of 512" or "Current streak
    2 of 3 days". The UBI tile explains how to earn it and that claims open at the next list update.
- **On someone else's profile,** tiles show Earned or Not earned yet, and nothing can be clicked.
- **List badges** offer a claim only when the published proof file lists the wallet and its root matches
  the chain.
- **Claim transactions** go through the same send path as the Shop: wagmi for browser wallets,
  `eth_sendTransaction` via Magic for email sign-ins. The app waits for the receipt, then re-reads. Running
  out of CELO for gas opens the existing gas pop-up.
- **The whole section is hidden** while `BADGES_ADDRESS` in `frontend/src/lib/constants.ts` is `null`,
  which it is until the contract is deployed. Merging this PR changes nothing users see.

Reads use one wagmi multicall: `balanceOfBatch` for ids 1–8 and each race, `isEligible` for ids 1–7,
`bestTile` and `streakCount` for progress, `ubiContributorRoot`, and `raceRoot` for each race in
`frontend/src/config/badges.ts`.

## Tests

- **Foundry (forge-std) with fuzzing:** `contracts/BlockSlideBadges.t.sol`, 42 tests at 1,000 fuzz runs
  each. It runs under both `forge test` (with `foundry.toml`) and `npx hardhat test solidity`. It covers:
  - every threshold exactly, and fuzzed over the full `uint32` / `uint256` input ranges (a tile never
    opens a streak badge, nor the reverse);
  - unknown ids, 8 and race ids refused by `claim`;
  - one claim per wallet per badge;
  - fuzzed transfers, batch transfers and approvals always reverting;
  - race and UBI Merkle claims over fuzzed lists of 1–16 wallets: every member claims once; outsiders,
    other members' proofs, wrong races and random proofs fail;
  - race and UBI lists never mixing, even under the same root;
  - a longer UBI list opening new wallets while old badges stay, and replaced or zeroed roots;
  - owner-only actions;
  - a re-entrant claim from a contract wallet;
  - end-to-end runs against the real Game2048 behind a proxy: games reaching 64, 512, 1024 and 2048;
    daily games to 3 and 7 days; a started-but-unsubmitted game not counting as a first game.
- **TypeScript:** `test/BlockSlideBadges.ts` deploys with the Ignition module, builds race and UBI trees
  with the scripts' code, sets the roots, and claims every proof. Two pinned trees are also checked by the
  frontend tests, so the builder, the contract and the app agree.
- **Frontend (vitest):**
  - tile states and progress text for all nine tiles;
  - proof-file validation for both list kinds, with leaves checked against Foundry `cast` vectors;
  - the card's markup and groups;
  - the list builders' selection rules;
  - that every metadata file names a 512×512 PNG that exists.
- **Celo fork rehearsal:** `scripts/checks/rehearse-badges.ts` runs the release on a fork of mainnet,
  against the live game and Safe. **Result: 111 of 111 checks at block 84,941,373.**

  | Step | Gas |
  |---|---|
  | Deploy | 1,973,982 |
  | Real wallets claim First game, 512, 1024, 2048 and 3-day streak | 59,952–60,018 each |
  | Safe's real signers open a race (Transaction Builder file) | 89,390 |
  | A listed wallet claims the race badge | 53,573 |
  | Safe opens the UBI list (built from the real `UbiContribution` events) | 88,301 |
  | The contributor claims First UBI contribution | 56,864 |

  - Each sample wallet that doesn't qualify for a badge is refused.
  - The rehearsal also covers a longer UBI list and closing each list.
  - Nobody qualified for 7- or 30-day at that block, so only refusals were tested for those.

## Decisions

Decided by the team on 9 Dec 2026:

1. **Race list:** top 10 by race XP among verified players, excluding team and admin wallets, from the
   confirmed final standings. The Safe sets each root only after the list is reviewed.
2. **No GoodDollar verification gate on claiming.** Badges carry no G$ value. If badges ever unlock
   rewards, gate the reward, not the badge.
3. **No revocation.** A badge reflects what the game recorded when it was claimed. The alternative is an
   owner burn, which undermines "soulbound" and adds a power the Safe would have to police.
4. **One token id per race.**

Decided on 10 Dec 2026:

5. **Race verification at the race's final block,** not when the list is built.
6. **Team wallets are left out of the UBI list.**
7. **UBI contributors are added weekly:** one Safe transaction per week that has new contributors.
   Approved by the product owner on 10 Dec 2026.
8. **Race 4 (Season 5) list approved as built:** the 10 wallets verified at block 83,793,641, including
   Champee_01 at place 2. The list is in `release/badges/race-4-list.json` and its root is
   `0xe32472e4…2b6191`. The Safe sets the root after the badges are deployed.

Earlier design choice, unchanged: **no snapshot path for past streaks.** On-chain state can't prove a
streak that has already reset, and the full history shows the only wallet affected is the team's own.

For the reviewer of each list:

- **Race 4 (Season 5):** the badge list's first places differ from the paid winners. Champee_01 is #2 by
  race XP and was verified at the final block, but made 4 paid Shop purchases during the race (the prize
  needed 10). The three paid winners are at places 1, 3 and 4.
