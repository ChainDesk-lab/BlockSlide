# Achievement badges: design

Status: implemented on `feat/achievement-badges`; **not deployed**. Deploying, setting race roots and
turning the profile section on are owner actions in [the runbook](../runbooks/BADGES_GO_LIVE_RUNBOOK.md).

## What players get

Four badges on the profile, each a soulbound ERC-1155 token on Celo that the player claims from their own
wallet, at most once per wallet:

| Badge | Token id | Rule, read at claim time |
|---|---|---|
| First 2048 | 1 | `Game2048.bestTile(player) >= 2048` |
| 7-day streak | 2 | `Game2048.streakCount(player) >= 7` |
| 30-day streak | 3 | `Game2048.streakCount(player) >= 30` |
| Race top 10 | 1000 + raceId | the wallet is in the Merkle root the team Safe set for that race |

Each race gets its own badge (Season 5 Race = race 4 = token 1004), so a player who places in two races
holds two race badges. "One per wallet per badge" holds for every token id.

## Contract: `BlockSlideBadges`

`contracts/BlockSlideBadges.sol`. OpenZeppelin 5.6 `ERC1155` + `Ownable`, compiled with the project's
`production` profile (solc 0.8.28, optimizer 200 runs, the same settings as Game2048).

- **Owner:** the team Safe `0x53C12c3F238F41a57282579aC659A1741375C773`, set in the constructor. The
  deployer wallet never owns it, so there's no ownership transfer to do.
- **Not upgradeable.** It holds no funds, and the rules are fixed at deployment. A future badge with a new
  on-chain rule (e.g. a 4096 tile) ships as a second contract, which the profile can read alongside this
  one. Race badges need no new code: the Safe sets a root per race.
- **Game reference:** `game` is immutable and points at the Game2048 **proxy**
  `0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6`. It reads only `bestTile(address)` and
  `streakCount(address)`, which every implementation since V1 has exposed with the same meaning. The
  constructor calls both once, so deploying against the wrong address fails instead of producing a contract
  whose claims always revert. **Any future game upgrade (Phase 3 included) must keep both getters and their
  meaning.**
- **Claims:** `claim(badgeId)` for ids 1–3; `claimRace(raceId, proof)` for races. Both mint to
  `msg.sender` only. Nobody, the owner included, can mint to someone else or take a badge back.
- **Soulbound:** `_update` reverts with `Soulbound()` for any movement that isn't a mint, so transfers,
  batch transfers and burns are impossible. `setApprovalForAll` reverts too, since an approval could
  never be used.
- **Owner actions (Safe):** `setRaceRoot(raceId, root)` and `setMetadataBase(base)`. A race root can be
  replaced to fix a wrong list, or set to zero to close a race's claims. Badges already claimed stay.
- **Views for the app:** `isEligible(player, id)` (ids 1–3, the contract's own rule, so the app never
  re-implements thresholds), `hasBadge(player, id)`, `raceRoot(raceId)`, `raceLeaf(raceId, player)`,
  `raceBadgeId(raceId)`, and `name()` / `symbol()` so explorers show a name.
- **Metadata:** `uri(id)` = `metadataBase + id + ".json"`, and `contractURI()` = `metadataBase +
  "collection.json"`. The initial base is `https://blockslide.app/badges/metadata/`, served from
  `frontend/public/badges/metadata/`.
- **Events:** the standard `TransferSingle` on mint, plus `BadgeClaimed(player, badgeId)`,
  `RaceRootSet(raceId, root)` and `MetadataBaseSet(base)`.

### Race Merkle format

Leaf = `keccak256(bytes.concat(keccak256(abi.encode(address player, uint32 raceId))))`. This is the
OpenZeppelin `StandardMerkleTree` leaf for `["address", "uint32"]`, double-hashed so a leaf can never be
mistaken for an inner node. Inner nodes use sorted-pair hashing (`MerkleProof.verify`). The race id is in
the leaf, so a proof for one race is useless for another.

`scripts/badges/race-root.ts` builds the tree from a list of wallets (at most 10, no duplicates). It writes
`frontend/public/badges/races/<raceId>.json` (root and each wallet's proof), plus the race badge's metadata
file. The app offers a claim only when that file's root equals `raceRoot(raceId)` on-chain.

### What the rules mean, measured on Celo (block 84,934,916, 9 Dec 2026)

Read for all 1,101 players of the live subgraph (`blockslide-leaderboard/2.0.0`):

- **First 2048: 1 player qualifies today** (`0xc02B…4BbB`). 7 have reached 1024. `bestTile` has existed since the first
  contract version. It agrees with the game's own 2048 reward flag for every player, so no 2048 was ever
  recorded anywhere else. The 449 players with `bestTile` 0 never submitted a score.
- **Streaks: nobody qualifies today; the highest current streak is 3.** `streakCount` is the streak as of
  the player's last submitted game. It doesn't decay with time: it resets to 1 at the next game after a
  missed day, unless a Streak Shield covers the gap (shield-covered days count, as they do in the game).
  So `streakCount >= 7` means the player reached a 7-day run and hasn't broken it since. A player who
  reached 7 in the past, then broke the streak, can't claim until they reach 7 again.
- **Past streaks lose nobody a badge.** All 5,290 `StreakUpdated` events were read from Blockscout; the
  subgraph counts exactly 5,290 score submissions, so none were missed. Only one wallet ever reached 7
  (peak 9, August 2026): `0xcb6f…1838`, the team's own wallet. Nobody has ever reached 30.

## Profile: "Badges" section

`frontend/src/components/BadgesCard.tsx`, shown on every profile between the stat cards and the run
history:

- Four tiles: First 2048, 7-Day Streak, 30-Day Streak, Race Top 10.
- **On the player's own profile,** a tile is one of: **Earned**; **Claim** (eligible, not yet claimed);
  or locked, with progress such as "Best tile 1,024 of 2,048" or "Current streak 3 of 7 days".
- **On someone else's profile,** tiles show Earned or Not earned yet, and nothing can be clicked.
- **The race tile** shows every race badge held. It offers a claim when a race's published proof file
  lists the wallet and its root matches the chain.
- **Claim transactions** go through the same send path as the Shop: wagmi for browser wallets,
  `eth_sendTransaction` via Magic for email sign-ins. The app waits for the receipt, then re-reads.
  Running out of CELO for gas opens the existing gas pop-up.
- **The whole section is hidden** while `BADGES_ADDRESS` in `frontend/src/lib/constants.ts` is `null`,
  which it is until the contract is deployed. Merging this PR changes nothing users see.

Reads use one wagmi multicall: `balanceOfBatch`, `isEligible` for ids 1–3, `bestTile` and
`streakCount` for progress, and `raceRoot` for each race in `frontend/src/config/badges.ts`.

## Tests

- **Foundry (forge-std) with fuzzing:** `contracts/BlockSlideBadges.t.sol`. It runs under both
  `forge test` (with `foundry.toml`) and `npx hardhat test solidity`. It covers:
  - eligibility at and around every threshold, and fuzzed over the full `uint32` / `uint256` input ranges;
  - one claim per wallet per badge;
  - fuzzed transfers, batch transfers and approvals always reverting;
  - Merkle claims over fuzzed lists of 1–16 wallets: every member claims once, outsiders, wrong races and
    swapped proofs fail, and a replaced or zeroed root closes old proofs;
  - owner-only actions;
  - a re-entrant claim from a contract wallet;
  - an end-to-end run against the real Game2048 behind a proxy: a 2048 game, then 7 daily games.
- **TypeScript:** `test/BlockSlideBadges.ts` builds a tree with the script's code, sets the root, and
  claims every proof on a Hardhat network.
- **Frontend (vitest):** badge states and progress text, proof-file validation, and the card's markup.
- **Celo fork rehearsal:** `scripts/checks/rehearse-badges.ts` runs the release on a fork of mainnet,
  against the live game and Safe:
  - deploy (1,834,693 gas);
  - the real 2048 wallet claims First 2048 (59,894 gas);
  - wallets below the thresholds are refused;
  - the Safe's real signers open a race from a Transaction Builder file (89,346 gas);
  - a listed wallet claims (53,477 gas), then the race is closed.

  Result: 35 of 35 checks at block 84,939,392.

## Decisions for the team

1. **Race list definition.** "Top 10" could mean the top 10 by race XP, or the top 10 players who met the
   prize rules. The contract takes any list of up to 10 wallets. Recommended: top 10 by race XP, because
   the badge rewards play and the prize rules (10 paid purchases) were about the payout. For Season 5
   that list isn't built yet; building it is a runbook step.
2. **Past streaks: no snapshot path.** On-chain state can't prove a streak that has already reset. The
   full history shows the only wallet affected is the team's own, so the contract has no snapshot claim
   path for streaks.
3. **No GoodDollar verification gate.** Badges carry no G$ value, so unverified players can claim. If
   badges ever unlock rewards, gate the reward, not the badge.
4. **No revocation.** A badge reflects what the game recorded when it was claimed. Scores are submitted
   by the client, so a cheated 2048 would still earn the badge. The alternative is an owner burn, which
   undermines "soulbound" and adds a power the Safe would have to police.
