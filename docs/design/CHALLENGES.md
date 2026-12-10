# 1-vs-1 challenges (no stakes): design

Status: design for PR (Phase 2 of 3). Nothing is deployed and no contract changes. Staked play is a
separate design: [STAKED_CHALLENGES_V2.md](STAKED_CHALLENGES_V2.md).

## What the player sees

1. Olivia finishes a game and submits it. The Submit card now offers **Challenge a friend**.
2. She taps it. Her wallet signs a free message (no transaction, no gas); email wallets sign without
   a prompt. She gets a link and shares it:
   `https://blockslide.app/challenge/k3J9xQ2mPq7w?seed=0x5c1e…9a4b&score=12340`
3. Sam opens the link. He sees "Olivia challenges you: beat 12,340 on the same board. 47 h left."
   Then he taps **Play this challenge**.
4. The game starts on Olivia's seed, so it has the same first tiles and the same random draws. Sam's
   `startSession` commits that seed on-chain, which locks the challenge to him. Others who open the
   link now see "Sam is playing this challenge".
5. Sam submits as usual. The result ("Sam won by 860", "Olivia won by 2,100" or "Tie") appears on the
   challenge page and in a **Challenges** section on both profiles.
6. If nobody finishes within 48 hours of the link being made, the challenge shows **Expired**.

A challenge game is an ordinary game. It earns XP, counts for streaks, the leaderboard and G$
milestone rewards, and passes the same verification gate (free games, then GoodDollar), exactly as
any other game does.

## Why no contract change is needed

| Need | What the live game already gives |
|---|---|
| The challenger's seed and score, provably theirs | `submitScore(score, highestTile, moveCount, seed, comboMoves)` puts the seed in calldata, sent from the player's own wallet, with a `ScoreSubmitted(player, score, highestTile)` log in the same receipt. The seed is public on-chain from that moment. |
| The friend plays the same seed | `startSession(seedHash)` accepts any hash. The friend commits `keccak256(challengeSeed)`, and the existing reveal check in `submitScore` proves he played that seed. |
| Proof the friend has started | `getSession(friend)` returns `active` and a `seedHash` equal to `keccak256(challengeSeed)`. Only the friend's wallet can make that true. |
| The friend's result | His `submitScore` transaction: sender = friend, seed = challenge seed, plus the `ScoreSubmitted` log and the block time. |

So every fact about a challenge is either a wallet signature or a transaction on Celo. The server
(Redis) only indexes them, and it checks each one against the chain before storing it.

## Rules

| Rule | Decision |
|---|---|
| Who can create | The wallet that sent the game's `submitScore`, proven by a signed message naming the game's transaction hash. One game can back several challenges, each with its own link and its own opponent. |
| Which games | Any successful `submitScore` (or `submitScoreWithUndos`, once that upgrade ships) sent directly to the game proxy `0xD551…ceB6`. |
| 1 vs 1 | One opponent per link (approved 10 Dec 2026). The first other wallet the server records becomes the opponent: by `accept` (its live on-chain session uses the challenge seed), or by a recorded result when nobody accepted. The challenger can't take their own challenge. |
| Result | The opponent's first game on the challenge seed in block order, with a block time from the challenge's creation (less 60 s of clock slack) up to its expiry. The server finds it on Celo itself; the device's report is only a faster path to the same answer (see "Finding results on Celo"). An earlier game by the same opponent replaces a later one that happened to be recorded first. A higher score wins and an equal score is a tie. Highest tile is shown but doesn't decide. |
| Expiry | 48 hours after the challenge is created (server time; approved 10 Dec 2026). A game the opponent submits after that still counts as a normal game but not as the challenge result. Once accepted, the challenge stays with the opponent until it expires. |
| Limits | 20 challenges created per wallet per 24 hours. A signature older than 10 minutes is refused, and a replayed signature returns the same challenge. Accept and result requests: 20 a minute per IP and 30 a minute per challenge (each reads Celo); over that, 429 `slow_down` with `Retry-After`, which the app retries. |
| Visibility | Public: challenger, opponent, seed, scores, times, tx hashes. All of it is already public on Celo. |

## The link

`/challenge/<id>?seed=<bytes32>&score=<n>`

- `id`: 12 random URL-safe characters chosen by the server. The id, not the seed, identifies the
  challenge, because one game can back several challenges.
- `seed` and `score` are carried in the link as specified. They are used for the link preview
  ("Beat 12,340 on BlockSlide"), which needs no database read, and as an integrity check. If they
  disagree with the stored challenge, the page says the link was changed and uses the stored values.
  The stored challenge is always the authority. Nobody can change the seed or score by editing the URL.

## Server: endpoints

All under `frontend/app/api/challenges/`. Redis is reached through the shared `getRedis()`. When it is
down, every write returns 503 and the pages say challenges are unavailable; no game is ever blocked.

| Method and path | Body or query | Checks | Result |
|---|---|---|---|
| `POST /api/challenges` | `{ address, gameTx, issuedAt, signature }` | Signature by `address` over the create message (EOA or ERC-1271/6492, reusing `verifyWalletSignature`); `issuedAt` within 10 minutes; rate limit; the transaction succeeded, went to the game proxy, called `submitScore`/`submitScoreWithUndos` from `address`, and its receipt has the matching `ScoreSubmitted` log. | 201 `{ challenge, link }` |
| `GET /api/challenges/<id>` | – | While the challenge waits for a result (up to a day after expiry), a scan of Celo first (at most ~4 s). | `{ challenge, names }` |
| `GET /api/challenges?address=0x…` | – | The same scan when any listed challenge is waiting. | The wallet's 20 most recent challenges, as challenger or opponent, plus `names` |
| `POST /api/challenges/<id>/accept` | `{ address }` | Rate limits; not expired; `address` ≠ challenger; no other opponent; `getSession(address)` is active and its `seedHash` = `keccak256(seed)`. | 200 `{ challenge }`; 409 if taken; 410 if expired; 429 `slow_down` |
| `POST /api/challenges/<id>/result` | `{ txHash }` | Rate limits; the transaction decodes as above; then `applyGame` (`lib/challenges.ts`), the same rules the scan applies. | 200 `{ challenge }`; 409 if it's someone else's challenge or a later game; 410 if late; 429 `slow_down` |
| `GET /api/challenges/scan` | `Authorization: Bearer <CRON_SECRET>` | Vercel cron, every 10 minutes; 503 while `CRON_SECRET` is unset, like the other cron routes. | One scan run (budget 45 s), as JSON |

Accepting and recording a result take a per-challenge Redis lock, so two tabs or two friends can't
race. The `names` map comes from one `getUsernames` call on the game.

Game transactions are read from each RPC in turn until one has them (`challengeChain.readSubmittedGame`).
On 10 Dec 2026 forno returned no receipt for a 7-hour-old game transaction in 4 of 5 reads while Ankr
returned it every time, and viem's fallback transport only moves on after an error, not after an empty
answer.

### Finding results on Celo (server scan)

So that a result never depends on the friend's device, the server looks for it itself
(`lib/challengeScan.ts`):

- **What it follows:** every challenge from its creation until nothing on Celo can change it: the scan has
  passed its result's block, or a block after its expiry.
- **How:** one shared cursor walks the game's `ScoreSubmitted` logs, in chunks of at most 5,000 blocks
  (forno's limit), each read twice and merged (public RPCs sometimes return an empty list). A log's
  transaction is read, for its seed, only when its player could still take a followed challenge
  (`couldTake`): not the challenger, the opponent if one is set, from the challenger's game block on.
  Decoded transactions are cached for 3 days. Each match goes through `applyGame` under the challenge's
  lock, exactly like a device report.
- **Failures:** a failed log read, or a game transaction no RPC can return after 3 tries, stops the run
  just before that block; the cursor never passes an unread block, and the next run continues there.
- **When:** on reads of a waiting challenge or a profile listing one (at most one run starts per 10 s,
  ~4 s budget, one run at a time), and every 10 minutes from the cron once `CRON_SECRET` is set. A result
  can appear a little after expiry: a game finished before the expiry still counts.
- **Cost:** about one log read per 5,000 blocks (~1.4 hours) twice, plus one transaction read per
  candidate game. On 10 Dec 2026 the game had 1 submission in the previous 24 hours. A real mainnet
  game was found by this code in one run (25,000 blocks, ~3 s).

### Storage

| Key | Value |
|---|---|
| `challenges:v1:c:<id>` | JSON record (below) |
| `challenges:v1:by:<wallet>` | sorted set of challenge ids, scored by creation time; challenger and opponent both indexed |
| `challenges:v1:sig:<keccak(signature)>` | challenge id, 15-minute TTL (replay returns the same challenge) |
| `challenges:v1:rate:<wallet>` | counter, 24-hour TTL |
| `challenges:v1:lock:<id>` | lock token, 30 s |
| `challenges:v1:rl:<ip:… or c:…>:<window>` | accept/result counter for one minute, expires after two |
| `challenges:v1:watch` | sorted set of challenge ids the scan still follows |
| `challenges:v1:scan:cursor` | last block the scan has read through |
| `challenges:v1:scan:recent` / `:lock` | at most one scan start per 10 s; one scan at a time |
| `challenges:v1:tx:<hash>` | a decoded game transaction (or "not a game"), 3 days |

```ts
interface ChallengeRecord {
  v: 1; id: string;
  challenger: Address; seed: Hex; score: number; highestTile: number; moveCount: number;
  gameTx: Hash; gameBlock: number; gameAt: number;      // the challenger's submitScore
  createdAt: number; expiresAt: number;                 // ms; expiresAt = createdAt + 48 h
  opponent: Address | null; acceptedAt: number | null;
  result: { score: number; highestTile: number; moveCount: number; tx: Hash; block: number; at: number } | null;
}
```

The status is derived, never stored:
- `open` when there is no opponent and the challenge hasn't expired;
- `accepted` when there is an opponent but no result and it hasn't expired;
- `won`, `lost` or `tied` when there is a result;
- `expired` otherwise.

## Client

- **`useGameSession.startSession(onSeedReady, { seed })`.** It commits the given seed instead of a new
  random one. The decision is the pure `challengeStartDecision` in `lib/challenges.ts`. If a session is already live with that seed, it resumes using the known seed. If a
  session is live with a different seed, it doesn't start. Instead it says: "You have a game in
  progress. Finish and submit it (or wait up to 2 hours for it to expire), then start the challenge."
  Nothing else in the start or submit path changes.
- **App, `/?tab=game&challenge=<id>`.**
  - Shows a challenge banner above the board, with **Play this challenge**. That runs the normal New
    Game path (verification gate included) with the challenge seed.
  - Once the chain shows the session, it posts `accept`.
  - When `scoreSubmitted` fires for a game on the challenge seed, it posts `result`. Posts that fail
    are kept in local storage (per wallet, at most 72 hours) and retried when the app opens. This is
    only the fast path: the server finds the result on Celo without it.
- **Submit card.** After a confirmed submit (phase `done`) it shows **Challenge a friend**, with
  share (Web Share API) and copy.
- **`/challenge/[id]` page.** It has server-side `generateMetadata` for link previews, the challenge
  card, a live countdown, the result, and **Play this challenge**, or **Sign in to play**.
- **Profile.** A **Challenges** card lists the latest challenges from that wallet's point of view: who,
  both scores, Won/Lost/Tied/Waiting/Expired, and a link to the challenge.

## Known limits (accepted because there are no stakes)

1. **The friend knows the seed before playing.** It is in the link, and on-chain since the
   challenger's submit. A determined friend could practise that board off-chain, or abandon a session
   and restart before submitting. The challenger played it blind.
2. **Scores are what the client reports.** The game contract checks the seed commitment, not the
   moves. This is true of every game today.
3. **Undo can be used in either game** (where available). The challenge page doesn't show undo counts,
   because the live game doesn't record them.
4. **The board generator uses only the last 32 bits of the seed** (`lib/gameLogic.ts`, mulberry32).
   Two seeds with the same last 8 hex digits produce the same game.
5. **A late result.** If no one opens the challenge or a profile and `CRON_SECRET` is unset, the server
   looks for a result only at the next read; a game finished before the expiry still counts then.
   Results don't depend on the friend's device (they did before 10 Dec 2026).

None of these is acceptable once G$ is at stake. The v2 design removes each of them.

## Tests

The frontend has 886 tests, all passing. Master has 811; this change adds 75.

- **`src/lib/challenges.test.ts`** (27 tests):
  - pure rules: message, link, status, outcome, start decision, time left, stored-record validation;
  - the transaction decoder against real ABI encodings: `submitScore` and `submitScoreWithUndos`;
    a reverted transaction, a call to another contract or another function, a missing or mismatched
    `ScoreSubmitted` log, and an oversized score;
  - seed parity: the same seed and moves give the same board and score;
  - the device's retry queue for results, and which replies it retries (`slow_down` yes, the daily
    creation limit no);
  - `applyGame`, the rules shared by the device report and the scan: the opponent set by a result, every
    refusal at its boundary (60 s before creation, the exact expiry), the same game again, a later game
    refused, an earlier one replacing it; `couldTake` and `wantsScan`;
  - reading a game across RPCs: one RPC without the receipt and the next with it; "not found" or
    "pending" only when no RPC has it; an error only when none can be read.
- **`src/lib/challengeRoutes.test.ts`** (25 tests): every endpoint end to end, with Redis and the
  chain faked. Transactions on the fake chain are real encodings, read by the real decoder.
  - create: a good signature; refusals for a wrong signer, a stale signature, someone else's game, a
    reverted transaction, another contract, an unconfirmed game; the rate limit; a replayed signature;
    a signature reused after a failed attempt;
  - accept: the session check, self-accept, a session on another seed, an expired session, taken,
    an expired challenge;
  - result: a win, a loss and a tie; the wrong seed, the wrong player, the challenger, late, early,
    reverted, a duplicate; a late report of a game that finished before expiry; a result with no
    accept;
  - list: newest first, for both players;
  - Redis or Celo down: 503;
  - the server's own search: reading a challenge finds an accepted friend's unreported game; the profile
    list finds a game nobody accepted or reported and makes its player the opponent; a failed scan
    never fails a read; the cron only with the right `CRON_SECRET`;
  - rate limits: 20 a minute per IP (accept and result share it; other IPs and the next minute are
    unaffected) and 30 a minute per challenge, with `Retry-After`.
  - Mutation check: removing any of 7 key rules (expiry, seed, opponent, self-accept, live session,
    own game, signature) makes a test fail.
- **`src/lib/challengeScan.test.ts`** (13 tests), the scan against an in-memory Redis and a fake Celo:
  - finds an accepted friend's game and stops following; with no accept, the first player becomes the
    opponent and a later one doesn't count;
  - skips the challenger, other seeds, early and late games, and reads only transactions that could
    matter; stops following an unplayed challenge after its expiry;
  - an earlier game replaces a later reported one; a range that once returns empty is still found;
  - a failed log read, a transaction no RPC returns yet, or a challenge locked by a report stops the run
    just before that block, and the next run finds the game; the time budget; at most one run per
    interval and one at a time; nothing to follow; the transaction cache.
  - Mutation check: each of 6 changes (one read per range, skipping a transaction a node can't find,
    moving the cursor past it, refusing an earlier game, one more request per minute, no scan on read)
    makes a test fail; so does taking one RPC's "not found" as final.
- **Checked on mainnet** (read-only, in-memory Redis): the scan code found the latest real game on its
  seed and recorded it, in one run of ~3 s over 25,000 blocks. Before the RPC change it needed a second
  run, because forno returned no receipt for that transaction.
- **`src/components/challenges.test.ts`** (10 tests):
  - headlines for each viewer; who can play; profile rows; the name fallback, kept in step with the
    leaderboard's;
  - the card and banner rendered (Play, sign in, no close button mid-game, taken);
  - source checks: New Game never passes its click event as a seed; challenge games go through the
    verification gate; the share card appears only after a confirmed submit; `startSession` commits
    the challenge seed and refuses to replace a live game on another seed.

**Checked by hand** on a production build (`next start`, local throwaway Redis, Celo read-only):
- the real decoder on mainnet games;
- every refusal through the HTTP API: own game, wrong seed, a real `startSession` transaction, a
  self-accept, no session, a bad signature;
- the challenge page (open, finished, edited link, unknown id) in light and dark, on desktop and
  mobile;
- the profile's Challenges card;
- the banner in each state.

**Not checked:** a full challenge between two real wallets on mainnet (create, accept, result). It
needs two players to sign transactions, which is the user's step.
