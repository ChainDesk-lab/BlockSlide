import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getAddress, type Address } from "viem";

import { network } from "hardhat";
import BlockSlideBadgesModule from "../ignition/modules/BlockSlideBadges.js";
import { MAX_RACE_WINNERS, buildRaceTree, buildUbiTree, raceLeaf, ubiContributorLeaf } from "../scripts/badges/badgeTrees.js";

/**
 * The list tooling against the contract: trees built by scripts/badges/badgeTrees.ts claim on a real
 * deployment made by the Ignition module. PINNED and PINNED_UBI are also asserted by the app's proof check
 * (frontend/src/lib/badges.test.ts), so the builder, the contract and the app agree on the same trees.
 */
const PINNED = {
  raceId: 4,
  wallets: ["0x00C8279d4B7289b386b60B516151aD54c0cb26C7", "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247", "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4"] as Address[],
  root: "0xcfbd7e35a0ce956b32c0f604d60e566e68f4c0b6d209dcefb62625897f94550a",
  proofOfFirst: [
    "0x83c62c29d061ff8c09874b6ea8b0afbeb1353b56ede3d676ddb081d3c0ba3158",
    "0xaacba7b6d4f6dca16a6bd4ae425d672a386c5018e44b8a410d8e3fdc38e0f089",
  ],
};

const PINNED_UBI = {
  wallets: PINNED.wallets,
  root: "0xd03b95f4e51046c1d01912fcd0503b3f4025c74a0f751632ea9dd6a09be9c3b1",
  proofOfFirst: [
    "0xab77de65df3bf770b6ebe3c1e3170adf75a56efbf100b2fb6f71a90a1e3558c0",
    "0x95de167aca4c5d7d32b79306f3b4260731350228e4d1b75f6b8a381c0bdafabf",
  ],
};

describe("BlockSlideBadges — lists and deployment", async function () {
  const { viem, ignition, networkHelpers } = await network.create();

  async function deploy() {
    const [owner, ...players] = await viem.getWalletClients();
    const game = await viem.deployContract("MockGameStats");
    const deployed = (await ignition.deploy(BlockSlideBadgesModule, {
      parameters: { BlockSlideBadges: { game: game.address, owner: owner.account.address } },
    })) as unknown as { badges: { address: Address } };
    const badges = await viem.getContractAt("BlockSlideBadges", deployed.badges.address);
    return { badges, game, owner, players };
  }

  it("the Ignition module wires the game, the owner and the metadata base", async function () {
    const { badges, game, owner } = await networkHelpers.loadFixture(deploy);
    assert.equal(getAddress((await badges.read.game()) as Address), getAddress(game.address));
    assert.equal(getAddress((await badges.read.owner()) as Address), getAddress(owner.account.address));
    assert.equal(await badges.read.uri([1n]), "https://blockslide.app/badges/metadata/1.json");
    assert.equal(await badges.read.ubiContributorRoot(), "0x0000000000000000000000000000000000000000000000000000000000000000");
  });

  it("the module's defaults are the Game2048 proxy and the team Safe", function () {
    // Read from the module itself, so a changed default can't slip through.
    const future = [...BlockSlideBadgesModule.futures].find((f) => "constructorArgs" in f) as unknown as { constructorArgs: { defaultValue?: string }[] };
    assert.deepEqual(future.constructorArgs.map((a) => a.defaultValue), [
      "0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6",
      "0x53C12c3F238F41a57282579aC659A1741375C773",
      "https://blockslide.app/badges/metadata/",
    ]);
  });

  it("every wallet of a 10-wallet list claims with the script's proof; outsiders can't", async function () {
    const { badges, owner, players } = await networkHelpers.loadFixture(deploy);
    const winners = players.slice(0, 10);
    const outsider = players[10];
    const tree = buildRaceTree(4, winners.map((w) => w.account.address).reverse());
    assert.equal(tree.badgeId, 1004);
    await badges.write.setRaceRoot([4, tree.root], { account: owner.account });

    for (const w of winners) {
      const wallet = getAddress(w.account.address);
      assert.equal(await badges.read.raceLeaf([4, wallet]), raceLeaf(4, wallet));
      const proof = tree.proofs[wallet];
      await viem.assertions.revertWithCustomErrorWithArgs(
        badges.write.claimRace([4, proof], { account: outsider.account }), badges, "NotEligible", [1004n]);
      await viem.assertions.emitWithArgs(
        badges.write.claimRace([4, proof], { account: w.account }), badges, "BadgeClaimed", [wallet, 1004n]);
      assert.equal(await badges.read.balanceOf([wallet, 1004n]), 1n);
    }
    assert.equal(await badges.read.balanceOf([outsider.account.address, 1004n]), 0n);
  });

  it("the pinned tree the app's tests also check: same root and proof, and the contract accepts it", async function () {
    const { badges, owner } = await networkHelpers.loadFixture(deploy);
    const tree = buildRaceTree(PINNED.raceId, PINNED.wallets);
    assert.equal(tree.root, PINNED.root);
    assert.deepEqual(tree.proofs[PINNED.wallets[0]], PINNED.proofOfFirst);
    await badges.write.setRaceRoot([PINNED.raceId, tree.root], { account: owner.account });
    await networkHelpers.impersonateAccount(PINNED.wallets[0]);
    await networkHelpers.setBalance(PINNED.wallets[0], 10n ** 18n);
    await viem.assertions.emitWithArgs(
      badges.write.claimRace([PINNED.raceId, PINNED.proofOfFirst as `0x${string}`[]], { account: PINNED.wallets[0] }),
      badges, "BadgeClaimed", [PINNED.wallets[0], 1004n]);
  });

  it("a race is closed until the root is set, and a replaced list shuts out a dropped wallet", async function () {
    const { badges, owner, players } = await networkHelpers.loadFixture(deploy);
    const wallets = players.slice(0, 3).map((w) => getAddress(w.account.address));
    const tree = buildRaceTree(5, wallets);
    await viem.assertions.revertWithCustomErrorWithArgs(
      badges.write.claimRace([5, tree.proofs[wallets[0]]], { account: players[0].account }), badges, "RaceClosed", [5]);
    await badges.write.setRaceRoot([5, tree.root], { account: owner.account });
    await badges.write.claimRace([5, tree.proofs[wallets[1]]], { account: players[1].account });

    const replaced = buildRaceTree(5, wallets.slice(1));
    await badges.write.setRaceRoot([5, replaced.root], { account: owner.account });
    await viem.assertions.revertWithCustomErrorWithArgs(
      badges.write.claimRace([5, tree.proofs[wallets[0]]], { account: players[0].account }), badges, "NotEligible", [1005n]);
    assert.equal(await badges.read.balanceOf([wallets[1], 1005n]), 1n);
  });

  it("the list builder refuses bad lists and is order-independent", function () {
    const [a, b] = PINNED.wallets;
    assert.equal(buildRaceTree(4, [a, b]).root, buildRaceTree(4, [b.toLowerCase(), a]).root);
    assert.notEqual(buildRaceTree(4, [a, b]).root, buildRaceTree(5, [a, b]).root);
    assert.throws(() => buildRaceTree(4, []), /empty/);
    assert.throws(() => buildRaceTree(4, [a, a.toLowerCase()]), /twice/);
    assert.throws(() => buildRaceTree(4, ["0x1234"]), /Not an address/);
    assert.throws(() => buildRaceTree(0, [a]), /Race id/);
    const eleven = Array.from({ length: MAX_RACE_WINNERS + 1 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);
    assert.throws(() => buildRaceTree(4, eleven), /at most 10/);
  });

  it("every contributor of a 12-wallet UBI list claims badge 8 with the script's proof; outsiders can't", async function () {
    const { badges, owner, players } = await networkHelpers.loadFixture(deploy);
    const contributors = players.slice(0, 12);
    const outsider = players[12];
    const tree = buildUbiTree(contributors.map((w) => w.account.address));
    assert.equal(tree.badgeId, 8);
    await viem.assertions.revertWithCustomError(
      badges.write.claimUbiContributor([tree.proofs[getAddress(contributors[0].account.address)]], { account: contributors[0].account }),
      badges, "UbiListClosed");
    await viem.assertions.emitWithArgs(
      badges.write.setUbiContributorRoot([tree.root], { account: owner.account }), badges, "UbiContributorRootSet", [tree.root]);

    for (const w of contributors) {
      const wallet = getAddress(w.account.address);
      assert.equal(await badges.read.ubiContributorLeaf([wallet]), ubiContributorLeaf(wallet));
      const proof = tree.proofs[wallet];
      await viem.assertions.revertWithCustomErrorWithArgs(
        badges.write.claimUbiContributor([proof], { account: outsider.account }), badges, "NotEligible", [8n]);
      await viem.assertions.emitWithArgs(
        badges.write.claimUbiContributor([proof], { account: w.account }), badges, "BadgeClaimed", [wallet, 8n]);
    }
    assert.equal(await badges.read.balanceOf([outsider.account.address, 8n]), 0n);
  });

  it("a longer UBI list lets a new contributor claim; earlier badges stay", async function () {
    const { badges, owner, players } = await networkHelpers.loadFixture(deploy);
    const first = players.slice(0, 3).map((w) => getAddress(w.account.address));
    const newcomer = getAddress(players[3].account.address);
    const before = buildUbiTree(first);
    await badges.write.setUbiContributorRoot([before.root], { account: owner.account });
    await badges.write.claimUbiContributor([before.proofs[first[0]]], { account: players[0].account });

    const after = buildUbiTree([...first, newcomer]);
    await badges.write.setUbiContributorRoot([after.root], { account: owner.account });
    await viem.assertions.emitWithArgs(
      badges.write.claimUbiContributor([after.proofs[newcomer]], { account: players[3].account }), badges, "BadgeClaimed", [newcomer, 8n]);
    await viem.assertions.revertWithCustomErrorWithArgs(
      badges.write.claimUbiContributor([after.proofs[first[0]]], { account: players[0].account }), badges, "AlreadyClaimed", [8n]);
    assert.equal(await badges.read.balanceOf([first[0], 8n]), 1n);
  });

  it("the pinned UBI tree the app's tests also check: same root and proof, and the contract accepts it", async function () {
    const { badges, owner } = await networkHelpers.loadFixture(deploy);
    const tree = buildUbiTree(PINNED_UBI.wallets);
    assert.equal(tree.root, PINNED_UBI.root);
    assert.deepEqual(tree.proofs[PINNED_UBI.wallets[0]], PINNED_UBI.proofOfFirst);
    // A race tree of the same wallets is a different tree: the two kinds of list never share proofs.
    assert.notEqual(tree.root, buildRaceTree(4, PINNED_UBI.wallets).root);
    await badges.write.setUbiContributorRoot([tree.root], { account: owner.account });
    await networkHelpers.impersonateAccount(PINNED_UBI.wallets[0]);
    await networkHelpers.setBalance(PINNED_UBI.wallets[0], 10n ** 18n);
    await viem.assertions.emitWithArgs(
      badges.write.claimUbiContributor([PINNED_UBI.proofOfFirst as `0x${string}`[]], { account: PINNED_UBI.wallets[0] }),
      badges, "BadgeClaimed", [PINNED_UBI.wallets[0], 8n]);
  });

  it("the UBI list builder refuses bad lists and is order-independent", function () {
    const [a, b] = PINNED.wallets;
    assert.equal(buildUbiTree([a, b]).root, buildUbiTree([b.toLowerCase(), a]).root);
    assert.throws(() => buildUbiTree([]), /empty/);
    assert.throws(() => buildUbiTree([a, a.toLowerCase()]), /twice/);
    assert.throws(() => buildUbiTree(["0x1234"]), /Not an address/);
    // No cap: the contributor list can hold any number of wallets.
    const many = Array.from({ length: 40 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);
    assert.equal(Object.keys(buildUbiTree(many).proofs).length, 40);
  });
});
