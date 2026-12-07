import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodeFunctionData, encodePacked, keccak256, parseEther } from "viem";

import { network } from "hardhat";

describe("Game2048 — integration", async function () {
  const { viem, networkHelpers } = await network.create();

  // ── Fixture ─────────────────────────────────────────────────────────────────

  // Deployed the way production is: the implementation (constructor takes only the UBI
  // recipient) behind an ERC1967 proxy, initialized with the token and identity.
  async function deploy() {
    const [owner, alice, bob, ubi] = await viem.getWalletClients();

    const token    = await viem.deployContract("MockERC20");
    const identity = await viem.deployContract("MockIdentity");
    const impl     = await viem.deployContract("Game2048", [ubi.account.address]);
    const initData = encodeFunctionData({
      abi: impl.abi,
      functionName: "initialize",
      args: [token.address, identity.address],
    });
    const proxy = await viem.deployContract("ERC1967Proxy", [impl.address, initData]);
    const game  = await viem.getContractAt("Game2048", proxy.address);

    // Fund treasury with 10 000 G$
    await token.write.mint([owner.account.address, parseEther("10000")]);
    await token.write.approve([game.address, parseEther("10000")]);
    await game.write.fundTreasury([parseEther("10000")]);

    // Whitelist alice
    await identity.write.whitelist([alice.account.address]);

    return { game, token, identity, owner, alice, bob, ubi };
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────

  const SEED: `0x${string}` = "0x00000000000000000000000000000000000000000000000000000000deadbeef";
  const SEED_HASH = keccak256(encodePacked(["bytes32"], [SEED]));

  async function startSession(game: Awaited<ReturnType<typeof deploy>>["game"], account: Awaited<ReturnType<typeof viem.getWalletClients>>[number]) {
    await game.write.startSession([SEED_HASH], { account: account.account });
  }

  async function submitScore(
    game: Awaited<ReturnType<typeof deploy>>["game"],
    account: Awaited<ReturnType<typeof viem.getWalletClients>>[number],
    score: bigint,
    highestTile: number,
    moveCount: bigint,
    comboMoves = 0n,
  ) {
    await game.write.submitScore(
      [score, highestTile, moveCount, SEED, comboMoves],
      { account: account.account },
    );
  }

  // ── Tests ────────────────────────────────────────────────────────────────────

  it("full happy-path session: start → play → submit → reward", async function () {
    const { game, token, alice } = await networkHelpers.loadFixture(deploy);

    const balanceBefore = await token.read.balanceOf([alice.account.address]);

    await startSession(game, alice);
    const session = await game.read.getSession([alice.account.address]);
    assert.equal(session.active, true);

    await submitScore(game, alice, 8000n, 512, 200n);

    const sessionAfter = await game.read.getSession([alice.account.address]);
    assert.equal(sessionAfter.active, false);

    const balanceAfter = await token.read.balanceOf([alice.account.address]);
    const REWARD_512 = await game.read.REWARD_512();
    const REWARD_256 = await game.read.REWARD_256();

    // Reaching 512 pays both the 512 and 256 tiers (first time)
    assert.equal(balanceAfter - balanceBefore, REWARD_512 + REWARD_256);
  });

  // V6 moved the verification gate from startSession to reward payment: an unverified
  // player can play and score, gets no G$, and the milestone pays once they verify.
  it("unverified player can play and score but gets no G$ until verified", async function () {
    const { game, token, identity, bob } = await networkHelpers.loadFixture(deploy);
    const treasuryBefore = (await token.read.balanceOf([game.address])) as bigint;

    await startSession(game, bob);
    await viem.assertions.emit(
      game.write.submitScore([8000n, 512, 200n, SEED, 0n], { account: bob.account }),
      game,
      "ScoreSubmitted",
    );
    assert.equal(await token.read.balanceOf([bob.account.address]), 0n);
    assert.equal(await token.read.balanceOf([game.address]), treasuryBefore);
    assert.equal(await game.read.claimedMilestones([bob.account.address]), 0);
    assert.equal(await game.read.bestScore([bob.account.address]), 8000n);

    await identity.write.whitelist([bob.account.address]);
    await startSession(game, bob);
    await submitScore(game, bob, 8000n, 512, 200n);
    const paid = ((await game.read.REWARD_512()) as bigint) + ((await game.read.REWARD_256()) as bigint);
    assert.equal(await token.read.balanceOf([bob.account.address]), paid);
    assert.equal(await token.read.balanceOf([game.address]), treasuryBefore - paid);
  });

  it("rejects wrong seed on submitScore", async function () {
    const { game, alice } = await networkHelpers.loadFixture(deploy);

    await startSession(game, alice);

    const badSeed: `0x${string}` = "0x0000000000000000000000000000000000000000000000000000000000000001";
    await viem.assertions.revertWithCustomError(
      game.write.submitScore([1000n, 256, 100n, badSeed, 0n], { account: alice.account }),
      game,
      "InvalidSeed",
    );
  });

  it("session expires after timeout — submitScore reverts", async function () {
    const { game, alice } = await networkHelpers.loadFixture(deploy);

    await startSession(game, alice);

    const timeout = await game.read.SESSION_TIMEOUT();
    await networkHelpers.time.increase(Number(timeout) + 1);

    await viem.assertions.revertWithCustomError(
      game.write.submitScore([1000n, 256, 100n, SEED, 0n], { account: alice.account }),
      game,
      "SessionExpired",
    );
  });

  it("milestone rewards are paid only once per address", async function () {
    const { game, token, alice } = await networkHelpers.loadFixture(deploy);

    // First game — 256 tile, earns REWARD_256
    await startSession(game, alice);
    await submitScore(game, alice, 1000n, 256, 50n);
    const afterFirst = await token.read.balanceOf([alice.account.address]);

    // Second game — 256 tile again, no additional reward
    await startSession(game, alice);
    await submitScore(game, alice, 1200n, 256, 60n);
    const afterSecond = await token.read.balanceOf([alice.account.address]);

    assert.equal(afterSecond, afterFirst, "Reward claimed twice");
  });

  it("bestScore and bestTile are updated correctly", async function () {
    const { game, alice } = await networkHelpers.loadFixture(deploy);

    await startSession(game, alice);
    await submitScore(game, alice, 3000n, 512, 150n);

    assert.equal(await game.read.bestScore([alice.account.address]), 3000n);
    assert.equal(await game.read.bestTile([alice.account.address]), 512);

    // Second game with lower score — best values unchanged
    await startSession(game, alice);
    await submitScore(game, alice, 100n, 256, 20n);

    assert.equal(await game.read.bestScore([alice.account.address]), 3000n);
    assert.equal(await game.read.bestTile([alice.account.address]), 512);
  });

  it("third party can expire a timed-out session", async function () {
    const { game, alice, bob } = await networkHelpers.loadFixture(deploy);

    await startSession(game, alice);

    const timeout = await game.read.SESSION_TIMEOUT();
    await networkHelpers.time.increase(Number(timeout) + 1);

    // Bob (or anyone) cleans up alice's stuck session
    await game.write.expireSession([alice.account.address], { account: bob.account });

    const session = await game.read.getSession([alice.account.address]);
    assert.equal(session.active, false);
  });

  it("leaderboard stores submitted scores", async function () {
    const { game, alice } = await networkHelpers.loadFixture(deploy);

    await startSession(game, alice);
    await submitScore(game, alice, 9999n, 1024, 400n);

    const board = await game.read.getLeaderboard();
    const entry = board.find((e) => e.player.toLowerCase() === alice.account.address.toLowerCase());
    assert.ok(entry, "Alice not found on leaderboard");
    assert.equal(entry!.score, 9999n);
  });
});
