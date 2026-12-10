# Staked challenges (v2): design only

Status: design only. Nothing here is built, deployed or approved. Free challenges (v1) are in
[CHALLENGES.md](CHALLENGES.md).

## Recommendation

Build staked challenges as **an escrow contract with a server referee**:

1. A G$ escrow contract on Celo, owned by the Safe.
2. The BlockSlide server deals each duel a secret seed and commits its hash on-chain.
3. Each player's full move list is posted on-chain.
4. The server replays the moves with the app's own engine and signs the result.
5. The seed is revealed with the result. Anyone can then recompute both scores from public data
   during a 24-hour objection window, and in that window the Safe can void the duel, which refunds
   both players.
6. Anyone can trigger a refund whenever a duel stalls.
7. Only GoodDollar-verified players can stake, one stake per person, with low limits.

Don't replay every game on-chain. It works: the engine is ported to Solidity and matches the app
exactly on real games (appendix). But it costs about **2 CELO per game, about 4 CELO per duel**, at
today's base fee of about 200 gwei. That is far more than any sensible G$ stake. Keep on-chain
replay as a later dispute path (option C), only if stakes grow.

The biggest risk that stays is **a bot or solver playing during the player's own session**. No
design prevents it. Verified-only play, low limits and monitoring keep it small.

Two approvals are needed before any build: (1) staking G$ at all (legal, and GoodDollar, since G$
is a UBI token); (2) the limits in "Limits".

## Why v1 can't carry stakes

| v1 limit (CHALLENGES.md) | Why it matters with money | v2 answer |
|---|---|---|
| Scores are whatever the client reports | Anyone can claim any score | Moves on-chain, replayed by the referee; anyone can recompute after the reveal |
| The friend sees the seed in the link before playing | Practise the exact board off-chain, then play it perfectly | The seed is secret until each player's on-chain start, and released once |
| The challenger picks their own seed | They can search for an easy board, or solve one offline before committing | The server deals the seed; neither player picks it |
| A session can be abandoned and restarted | Retry until lucky | One release per player per duel; no submission by the deadline scores 0 |
| The board generator uses 32 of the seed's 256 bits | Only 2³² distinct games, which can be precomputed | Engine v2 for staked games uses all 256 bits (versioned; normal games unchanged) |
| Undo where available | Unequal tools | Undo disabled in staked games |

## Threats

| Threat | Mitigation | What remains |
|---|---|---|
| Fake score | Replay of the posted moves; public recomputation after the reveal; objection window | Referee key misuse (below) |
| Knowing the board in advance | Dealt secret seed, committed on-chain, released at the on-chain start | A server insider leaking seeds; team wallets are excluded from staking |
| Retrying | One release; deadline; 0 if nothing is submitted | – |
| Bot or solver during the session | Verified humans only; low limits; flags on move timing (reviewed by a person, never automatic penalties) | **Real, and the main residual risk** |
| Playing yourself for someone else's money, or farming | `isWhitelisted` on both; different `getWhitelistedRoot`, so a linked wallet can't be the opponent | Two real people colluding; capped by limits |
| Referee key stolen | Caps on stakes and total escrow; objection window with Safe veto; Safe rotates the key; key in a KMS | Losses up to the caps until noticed |
| Referee offline or server down | Anyone can refund a duel with no result by its hard deadline (7 days) | Delay, not loss |
| Escrow bug | Small contract, no upgrades (a new version is a new contract), invariant and fuzz tests, external review, caps | Standard contract risk |
| G$ calling back during a transfer | Checks-effects-interactions plus a reentrancy guard; assume G$ transfers can call into contracts | – |
| Wagering rules | Approval before build | A legal and partner question, not a technical one |

## How to check scores: three options

| | A. Server replay + signed result **(recommended)** | B. On-chain replay of every game | C. Optimistic: on-chain replay only on dispute |
|---|---|---|---|
| Who is trusted | The BlockSlide referee key, bounded by caps, a public reveal and the Safe veto | Nobody (the chain) | Nobody, if someone watches and disputes in time |
| Gas per duel | About 0.5M gas, about 0.1 CELO in total: per player approve, stake, start and moves (~220k); then result and finalize (~140k) | A + 2 replays (~21M gas) ≈ **4 CELO** more (measured) | Like A, + ~2 CELO only when someone disputes |
| Longest game | No limit | ≈ 2,800 moves to fit Celo's 30M block gas limit | Same as B, on dispute |
| Seed | Dealt by the server; needed anyway for "play first, then share" | Must also be hidden, so it needs a dealer anyway, or the C-style flow | Seed from a future block after **both** have staked; both then play the same fresh board |
| Flow | Same as v1: play, share the score, friend answers | Same as A | Different: a duel both accept first, then both play |
| Engine | The app's own TypeScript, identical by construction | Solidity copy, kept identical forever | Solidity copy, kept identical forever |
| Build size | Escrow + referee service | Escrow + on-chain engine | Escrow + on-chain engine + dispute game and bonds |

**Why A.** v1's flow is asynchronous: the challenger plays, then shares a score to beat. For that
to be fair with money, the second player must not know the board until they start. On-chain
everything is public, so some party has to hold the seed until then: a dealer. Once a dealer is
trusted with the seed, having it also replay the moves adds no new trust. It also costs almost
nothing. Option A then makes the result public and checkable through the reveal and the posted
moves, and bounds the trust with caps and the Safe veto.

**When C is worth it.** If stakes ever grow beyond what the caps allow, move to C. Both players
stake first, then a seed from a block after acceptance makes the board unknowable to everyone, with
no dealer. Disputes are settled by the on-chain engine. The benchmark shows the engine is feasible.
The costs are the different flow and a Solidity engine that must match the app forever.

## The recommended design (A)

### Flow

```
Challenger                              Escrow (Celo)                         Referee (server)
──────────                              ─────────────                         ────────────────
"Stake a challenge" (amount) ─────────────────────────────────────────────▶   new seed S (256-bit CSPRNG)
                                                                              signs (duelId, keccak256(S, duelId), expiry)
create(stake, commit, expiry, sig) ───▶ takes stake, stores commit
startPlay(duelId) ────────────────────▶ records start A
                                        ◀──── watches ─────────────────────   releases S to A once
plays (no undo); submitMoves(moves) ──▶ stores keccak(moves), event
                                        ◀──── reads moves, replays ────────   score A (shown on the link)
shares link ─▶ Friend
               accept(duelId) ────────▶ isWhitelisted, other root, limits; takes stake
               startPlay(duelId) ─────▶ records start B ───────────────────▶  releases S to B once
               plays; submitMoves ────▶ stores keccak(moves), event ───────▶  replays → score B
                                        ◀── proposeResult(S, A, B, sig) ───   reveals S on-chain
                                        24 h objection window: anyone recomputes from S + posted moves;
                                        the Safe may voidDuel (refund both)
               finalize(duelId) ──────▶ winner gets both stakes; a tie refunds both
```

### Escrow contract (sketch)

```solidity
interface IBlockSlideDuels {
    // players
    function create(uint96 stake, bytes32 seedCommit, uint64 acceptBy, bytes calldata dealerSig) external returns (uint256 duelId);
    function cancel(uint256 duelId) external;                        // challenger, before acceptance: refund
    function accept(uint256 duelId) external;                        // deposits the same stake
    function startPlay(uint256 duelId) external;                     // starts this player's clock (2 h)
    function submitMoves(uint256 duelId, bytes calldata moves) external; // 2 bits per move; one submission each
    // settlement
    function proposeResult(uint256 duelId, bytes32 seed, uint32 scoreA, uint32 scoreB, bytes calldata refereeSig) external;
    function finalize(uint256 duelId) external;                      // anyone, after the objection window
    function refundStale(uint256 duelId) external;                   // anyone: not accepted by acceptBy, or no result 7 days after acceptance
    // Safe only
    function voidDuel(uint256 duelId) external;                      // during the objection window, or when stuck: refund both
    function setReferee(address referee) external;
    function setLimits(Limits calldata limits) external;             // within hard caps in code
    function pause(bool paused) external;                            // blocks create/accept only; refunds always work
}
```

- **States:** Open → Accepted → Proposed → Finalized, or Cancelled / Refunded / Voided.
- **Checks in `proposeResult`:**
  - `keccak256(seed, duelId)` equals the commit;
  - the signature is the referee's over (duelId, seed, scores, both move hashes);
  - a player who submitted nothing by their deadline scores 0, and if neither submitted, both are
    refunded.
- **Invariants for the tests:**
  - the G$ held equals the sum of live stakes;
  - a duel pays out at most once and never more than 2× its stake;
  - no function, the Safe's included, can send escrowed G$ anywhere but the two players;
  - pausing never blocks a refund.
- **Not upgradeable.** A new version is a new contract, and the old one keeps settling its duels.
  This removes the "one key upgrades the vault" risk.

### Refunds

| Situation | What happens | Who can trigger |
|---|---|---|
| Nobody accepts by `acceptBy` (48 h) | Challenger refunded | Anyone |
| Challenger changes their mind before acceptance | Challenger refunded | Challenger |
| Tie | Both refunded | `finalize` |
| Neither player submits moves by their deadlines | Both refunded | `proposeResult` or `refundStale` |
| No result 7 days after acceptance (referee down) | Both refunded | Anyone |
| Safe voids during the objection window | Both refunded | Safe |
| Contract paused | New duels blocked; every refund path still works | – |

### Verified-only play

- `create` and `accept` require `identity.isWhitelisted(msg.sender)`, using the GoodDollar Identity
  `0xC361…2F42`, which the game already uses.
- The two players must have different `getWhitelistedRoot`. That function exists on that contract;
  an unverified wallet returns the zero address, checked 10 Dec 2026. So nobody can stake against
  their own linked wallet.
- A Safe-managed exclusion list covers team wallets, the referee and the Safe's signers.
- Verification is re-checked at `accept` and at `finalize`. A player de-whitelisted in between is
  refunded rather than paid.

### Limits

These are proposals. All are Safe-settable within hard caps written into the contract.

| Limit | Launch value | Hard cap in code |
|---|---|---|
| Stake per duel | 10–100 G$ | 1,000 G$ |
| Open duels per verified person (by root) | 3 | 10 |
| G$ staked per person per day | 300 G$ | 3,000 G$ |
| G$ held by the escrow in total | 10,000 G$ | 100,000 G$ |
| Fee | 0% (or 5% to GoodDollar UBI, as the Shop does) | 5% |
| Moves per game (a 2048 game ends near 1,000–1,300) | 2,500 | 2,500, so an on-chain replay fits in one block if C follows |

### Seed and engine for staked games

- The seed is 256 bits from a CSPRNG, made per duel. It is stored encrypted at rest, committed
  on-chain at creation, released to each player once (after their `startPlay` is mined), and
  revealed on-chain with the result.
- **Engine v2** (staked games only) draws randomness from `keccak256(seed, n)` instead of mulberry32
  over 32 bits. Each duel records its engine version. Normal games keep today's engine, so nothing
  in the live game changes.
- Undo is off. A reload resumes the same board, because the moves are kept on the device and the
  seed can be re-fetched by the same player for the same duel. Not submitting by the deadline scores 0.
- The moves are posted in full. 1,000 moves are 250 bytes, about 50k gas in total, about 0.01 CELO.

### Referee service

- New API routes and a worker in the existing Next app. It watches `startPlay` and `submitMoves`
  events, releases seeds, replays the moves with `frontend/src/lib/gameLogic.ts` (engine v2), and
  sends `proposeResult`.
- The referee key is held in a cloud KMS and used only for referee signatures. It holds no funds
  beyond gas. The Safe can rotate it.
- Each duel's seed, moves, replayed scores and move timestamps are logged. After the reveal, a
  public page lets anyone replay a duel.
- Monitoring alerts on:
  - stalled duels;
  - a disagreement between a public recomputation and the proposed result;
  - unusual move timing.

## What it would take

| Part | Work |
|---|---|
| Escrow contract | About 300 lines. Unit, fuzz and invariant tests (Foundry), a fork rehearsal like the UBI upgrade, and an external review before any mainnet G$ |
| Engine v2 | The 256-bit RNG in the TypeScript engine, versioned, with parity tests against today's engine for normal games |
| Referee | KMS key, watcher and worker, seed store, replay, `proposeResult` sender, public replay page, alerts |
| Frontend | "Stake a challenge", approval and stake, timed play without undo, accept flow, results and refunds on profiles |
| Runbook | Deploy, Safe configuration (referee, limits, exclusion list), first-duel checks, pause and void procedures |

## Decisions for you

1. Whether to allow G$ staking at all. Get legal and GoodDollar sign-off first.
2. Approach A (recommended; keeps v1's "beat my score" flow) or C (both stake first, no dealer, a
   different flow).
3. The limits in the table, and a fee of 0% or 5% to UBI.
4. The objection-window length (24 h proposed), and who watches it.
5. Whether to plan the on-chain dispute path (C) as a follow-up, or not at all.

## Appendix: on-chain replay benchmark (measured)

Files: [staked-v2-replay-benchmark/](staked-v2-replay-benchmark/). The benchmark is standalone:
forge, not part of the Hardhat build, not deployed. To regenerate the games, run
`npx vite-node ../docs/design/staked-v2-replay-benchmark/gen-games.ts` from `frontend/`. Then run
`node make-tests.mjs && forge test -vv` in that folder.

**Method.**
- The app's engine (`frontend/src/lib/gameLogic.ts`, unchanged) played 6 games with a simple
  expectimax bot. Five reached 2048, in 969–1,209 moves; one of those includes deliberately
  invalid (no-op) moves. One stops at 200 moves.
- The move lists are packed 2 bits per move.
- Two Solidity ports replay them:
  - `Replay2048.sol`, a line-by-line port;
  - `ReplayPacked.sol`, with the board in one word and lines in stack variables.
- Each replay must reproduce the score, the best tile, the number of effective moves and the win
  exactly.

**Result.** All 12 replays match the TypeScript engine exactly, so a bit-exact on-chain engine is
possible.

| Game | Effective moves | Score | Straight port: gas | Packed: gas | Packed: gas per move |
|---|---|---|---|---|---|
| 1 | 1,000 | 20,660 | 36,594,422 | 10,408,275 | 10,399 |
| 2 | 969 | 20,428 | 34,493,200 | 9,709,555 | 10,011 |
| 3 | 1,209 | 24,492 | 46,451,845 | 13,050,828 | 10,787 |
| 4 | 995 | 20,864 | 35,256,312 | 9,823,768 | 9,864 |
| 5 (with no-op moves) | 987 | 20,576 | 36,514,678 | 10,243,432 | 10,369 |
| 6 | 200 | 2,660 | 6,131,374 | 1,969,052 | 9,801 |

Gas is measured inside the test call, so a real transaction adds about 21k plus calldata.

**What it costs.**
- Celo's block gas limit is 30,000,000 and the base fee was about 200 gwei (read on 10 Dec 2026).
- The straight port can't replay a 2048 game in one transaction at all.
- The packed engine needs about 10.4M gas for a typical 2048 game, about 2.1 CELO. A duel has two
  games, so about 4 CELO.
- Hand-written assembly might halve that. That is still far above a 10–100 G$ stake.
- The longest replay that fits in a block is about 2,800 moves. Hence the 2,500-move cap in
  "Limits".
