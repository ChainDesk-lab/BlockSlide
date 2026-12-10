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
| 1 vs 1 | The first other wallet whose on-chain session uses the challenge seed and is registered with the challenge becomes the opponent. The challenger can't take their own challenge. |
| Result | The opponent's first submitted game on the challenge seed that the server records, from a block after the challenge was made, with a block time no later than the expiry. A higher score wins and an equal score is a tie. Highest tile is shown but doesn't decide. |
| Expiry | 48 hours after the challenge is created (server time). A game the opponent submits after that still counts as a normal game but not as the challenge result. Once accepted, the challenge stays with the opponent until it expires. |
| Limits | 20 challenges created per wallet per 24 hours. A signature older than 10 minutes is refused, and a replayed signature returns the same challenge. |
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
| `GET /api/challenges/<id>` | – | – | `{ challenge, names }` |
| `GET /api/challenges?address=0x…` | – | – | The wallet's 20 most recent challenges, as challenger or opponent, plus `names` |
| `POST /api/challenges/<id>/accept` | `{ address }` | Not expired; `address` ≠ challenger; no other opponent; `getSession(address)` is active and its `seedHash` = `keccak256(seed)`. | 200 `{ challenge }`; 409 if taken; 410 if expired |
| `POST /api/challenges/<id>/result` | `{ txHash }` | The transaction decodes as above; seed = challenge seed; sender = opponent (or, if none yet and the challenge is open, any wallet other than the challenger, which then becomes the opponent); block time from the challenge's creation up to its expiry; no result yet. | 200 `{ challenge }`; 409 if it's someone else's challenge; 410 if late |

Accepting and recording a result take a per-challenge Redis lock, so two tabs or two friends can't
race. The `names` map comes from one `getUsernames` call on the game.

### Storage

| Key | Value |
|---|---|
| `challenges:v1:c:<id>` | JSON record (below) |
| `challenges:v1:by:<wallet>` | sorted set of challenge ids, scored by creation time; challenger and opponent both indexed |
| `challenges:v1:sig:<keccak(signature)>` | challenge id, 15-minute TTL (replay returns the same challenge) |
| `challenges:v1:rate:<wallet>` | counter, 24-hour TTL |
| `challenges:v1:lock:<id>` | lock token, 30 s |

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
    are kept in local storage (per wallet, at most 72 hours) and retried when the app opens.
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
5. **A result posted from a different device than the one that played is not found automatically.**
   The playing device retries for 72 hours. A server-side log scan is a possible follow-up.

None of these is acceptable once G$ is at stake. The v2 design removes each of them.

## Tests

The frontend has 860 tests, all passing. Master has 811; this change adds 49.

- **`src/lib/challenges.test.ts`** (20 tests):
  - pure rules: message, link, status, outcome, start decision, time left, stored-record validation;
  - the transaction decoder against real ABI encodings: `submitScore` and `submitScoreWithUndos`;
    a reverted transaction, a call to another contract or another function, a missing or mismatched
    `ScoreSubmitted` log, and an oversized score;
  - seed parity: the same seed and moves give the same board and score;
  - the device's retry queue for results.
- **`src/lib/challengeRoutes.test.ts`** (19 tests): every endpoint end to end, with Redis and the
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
  - Redis or Celo down: 503.
  - Mutation check: removing any of 7 key rules (expiry, seed, opponent, self-accept, live session,
    own game, signature) makes a test fail.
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
