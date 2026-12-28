# V9 go-live runbook (Undo consumeUndo fix + XP to G$ conversion)

Design: `docs/design/XP_CONVERSION.md` (read its V9 note first). Target: Safe batch files ready by **2 Jan 2027**;
the 4-week trial starts at launch. The user signs and sends every mainnet transaction. Nothing here sends one.

## Fixed facts (checked 21 Dec 2026)

| Item | Value |
|---|---|
| Proxy (Game2048, UUPS) | `0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6` |
| Live implementation (V8) | `0x7a28DA31DedC9e3590E644a34BD7935Ed7a50c84`, from master `6e437412` (#119); the rollback target |
| Owner (Safe, 2 of 3) | `0x53C12c3F238F41a57282579aC659A1741375C773` |
| G$ | `0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A` |
| Identity (`getWhitelistedRoot` present) | `0xC361A6E67822a0EDc17D899227dd9FC50BD62F42` |
| UBIScheme (constructor `ubiRecipient`) | `0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1` |
| Storage | V8 ends at slot 67; V9 appends 68–76 |
| Runtime size | 23,425 bytes of the 24,576-byte limit (1,151 bytes of headroom), at 100 optimizer runs |
| Optimizer | 100 runs, permanently (`foundry.toml`, `hardhat.config.ts`). Do not change it. See the note below. |
| Trial settings (revised 28 Dec 2026) | pool 10,000 G$ a week, ceiling 0.2 G$ per XP, minimum 1,000 XP per conversion, cap 10,000 XP per person a week |

> **Optimizer note (permanent): keep `optimizer_runs` and `runs` at 100.** The live V9 implementation was built at 100 runs. Master was 200 before #147. A 200-run build of the same source has different bytecode, so it cannot be checked against the live implementation. The trade-off: 100 runs costs 0.5 to 1.6% more gas per call (startSession 3,524 vs 3,468; submitScore 29,164 vs 29,016; buyXpBoost 37,418 vs 37,186), but the runtime is 23,425 bytes instead of 23,620, which keeps the contract under the 24 KB limit. Any upgrade to this source must be built at 100 runs and checked with `scripts/checks/check-storage-layout.ts` and the bytecode comparison in `deploy-game2048-v9.ts`. Changing the setting is a contract change: it needs a new bytecode check and a new approval.

## 1. Build and checks (nobody signs)

```
npx hardhat build --build-profile production
npx hardhat test --build-profile production            # 224 passing, 0 failing; 3 fork tests skip without CELO_RPC_URL
npx hardhat run --build-profile production scripts/checks/check-storage-layout.ts   # 56/56, against the live bytecode
CELO_RPC_URL=https://forno.celo.org forge test --match-path contracts/Game2048V9Fork.t.sol -vv   # 5 fork tests
```

Record the runtime keccak of the build (for the go-live record): the storage check prints it for the baseline, and the
upgrade script prints it for the deployed implementation.

## 2. Deploy the implementation (the user; any wallet, gets no rights)

Use `scripts/release/deploy-game2048-v9.ts`. It is a dry run unless `DEPLOY=1` is set, and it refuses unless the live proxy is V8 at
initializer 8, the storage check passes against the live bytecode, and the build uses the optimizer at 100 runs. Sequence:

```
DEPLOYER=0x<deployer> npx hardhat run --build-profile production scripts/release/deploy-game2048-v9.ts     # dry run, records the nonce
read -rs CELO_PRIVATE_KEY && export CELO_PRIVATE_KEY                                                       # silent entry, not stored
DEPLOY=1 ETHERSCAN_API_KEY=... npx hardhat run --build-profile production scripts/release/deploy-game2048-v9.ts
unset CELO_PRIVATE_KEY
```

The deploy is recorded in `docs/safe-batches/game2048-v9-deploy-state.json`; a second `DEPLOY=1` is refused. After the post-deploy
checks and Celoscan verification, the script writes the Safe batch through step 3. Constructor argument `ubiRecipient =
0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1`, the same as the live V8 implementation.

Optimizer: 100 runs (the V9 build). Measured against 200 runs: startSession +1.6%, submitScore +0.5%, buyStreakShield +0.7%,
buyXpBoost +0.6%, buyUndoMove +0.5%. Runtime 23,425 bytes at 100 runs (1,151 bytes headroom), against 23,620 at 200.

## 3. Upgrade batch (the Safe: 2 sign, 1 executes)

```
ACTION=upgrade IMPL=<deployed V9 address> npx hardhat run --build-profile production scripts/release/make-v9-safe-batch.ts
```

The script refuses unless the proxy still runs V8, the deployed code is this build (metadata and immutables
excluded), `ubiRecipient()` is the UBIScheme, and `IMPLEMENTATION_VERSION()` is 9. The file is
`release/safe/v9-upgrade-<IMPL>.json`: upgradeToAndCall(IMPL, 0x), no initializer. Conversion stays off.

**Read-only checks after the upgrade:** the implementation slot equals IMPL; owner is the Safe; `conversionParams()` pool = 0 (and cap = 0);
`weeklyCapXp()` = 0; `conversionReserved()` = 0; `consumeUndo(other)` reverts `NotPlayer`; a sampled player's `xp`,
`bestScore`, `streakCount`, `undoCredits` are unchanged.

## 4. Parameters batch (after the upgrade, before anyone converts)

```
ACTION=params EXPECT_IMPL=<deployed V9 address> npx hardhat run --build-profile production scripts/release/make-v9-safe-batch.ts
```

Sets `setConversionParams(10,000 G$, 0.2 G$/XP, 1,000 XP, 10,000 XP)`. Before any conversion, confirm
free G$ (`balanceOf(proxy)` minus `conversionReserved()`) is at least 10,000 G$; the first conversion reverts `PoolNotFunded` otherwise.

## 5. Stop and rollback

- **Stop conversions** (keeps claims working): `ACTION=stop EXPECT_IMPL=<deployed V9 address>` (cap 0). Immediate.
- **Pause new weeks:** `ACTION=pool-off EXPECT_IMPL=<deployed V9 address>` (pool 0).
- **Rollback the code** (only for a bug in V9): `ACTION=rollback-upgrade` (back to V8, `0x7a28…0c84`).
  Once conversions have happened, set the cap to 0 first: V8 code would let milestone and daily rewards spend reserved
  G$, so the first response is to stop, not to roll back. Storage persists, so upgrading again restores every balance.

## 6. Not in this batch set

- **The "Convert XP" profile card** (follow-up PR; hidden while `weeklyPool` is 0).
- **Undo in the app:** `feat/undo-step` (e608f7e4) calls `consumeUndo(player)` per undo from the player's wallet. Its
  frontend is not yet ported onto current master, so until it ships, undo credits are spent by no screen.
- **Treasury alert:** ported in this branch (`/api/treasury`, `/api/treasury/check`, hourly; `TREASURY_ALERT_G`, default 20,000).
