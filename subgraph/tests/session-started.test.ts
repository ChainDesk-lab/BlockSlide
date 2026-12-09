import { afterEach, assert, clearStore, describe, newMockEvent, test } from "matchstick-as/assembly/index";
import { Address, BigInt, Bytes, ethereum } from "@graphprotocol/graph-ts";
import { SessionStarted } from "../generated/Game2048/Game2048";
import { handleSessionStarted } from "../src/mapping";

// The first event the subgraph indexes, and the one blockslide-leaderboard/3.0.0 failed on:
// block 69,635,473 (2026-06-15 15:10:31 UTC), tx 0x042dd43d…7873, log 0, SessionStarted(0xcb6f…1838).
// The log has the player in topic 1 and no data.
const GAME = Address.fromString("0xd551317265b9c4d1d453d399d8b8fa0b98d8ceb6");
const SOSO = Address.fromString("0xcb6f72152db12546b21ef0dd5f614ca532531838");
const FIRST_TX = "0x042dd43de7ed51ec95fedacd8f84e6ec5ad1ad5af5e0414eabfb317ff0c27873";
const FIRST_BLOCK = 69_635_473;
const FIRST_TS = 1_781_536_231;

function sessionStarted(player: Address, block: i32, timestamp: i32, tx: string, logIndex: i32): SessionStarted {
  let e = changetype<SessionStarted>(newMockEvent());
  e.address = GAME;
  e.logIndex = BigInt.fromI32(logIndex);
  e.transaction.hash = Bytes.fromHexString(tx);
  e.block.number = BigInt.fromI32(block);
  e.block.timestamp = BigInt.fromI32(timestamp);
  e.parameters = [new ethereum.EventParam("player", ethereum.Value.fromAddress(player))];
  return e;
}

afterEach(() => { clearStore(); });

describe("SessionStarted", () => {
  test("the first indexed event (block 69,635,473, Soso) creates the player with every required field", () => {
    handleSessionStarted(sessionStarted(SOSO, FIRST_BLOCK, FIRST_TS, FIRST_TX, 0));
    let id = SOSO.toHexString();
    assert.entityCount("Player", 1);
    assert.fieldEquals("Player", id, "gamesStarted", "1");
    assert.fieldEquals("Player", id, "gamesPlayed", "0");
    assert.fieldEquals("Player", id, "xp", "0");
    assert.fieldEquals("Player", id, "bestScore", "0");
    assert.fieldEquals("Player", id, "isVerified", "false");
    assert.fieldEquals("Player", id, "firstSeen", FIRST_TS.toString());
    assert.fieldEquals("Player", id, "lastUpdated", FIRST_TS.toString());
    assert.fieldEquals("Player", id, "totalGEarned", "0");
    assert.fieldEquals("Player", id, "totalGSpent", "0");
    assert.fieldEquals("Player", id, "lastShieldCount", "0");
    assert.fieldEquals("Player", id, "referralCount", "0");
    assert.fieldEquals("Player", id, "undoCreditsPurchased", "0");
    assert.fieldEquals("Player", id, "cosmeticsOwned", "[]");
    assert.fieldEquals("Player", id, "totalUbiContributed", "0");
    assert.fieldEquals("Player", id, "ubiContributionCount", "0");
    assert.fieldEquals("Player", id, "totalUbiUnverified", "0");
    assert.fieldEquals("Player", id, "ubiUnverifiedCount", "0");
  });

  test("another session counts again and keeps firstSeen", () => {
    handleSessionStarted(sessionStarted(SOSO, FIRST_BLOCK, FIRST_TS, FIRST_TX, 0));
    handleSessionStarted(sessionStarted(SOSO, FIRST_BLOCK + 100, FIRST_TS + 500,
      "0x3333333333333333333333333333333333333333333333333333333333333333", 2));
    let id = SOSO.toHexString();
    assert.entityCount("Player", 1);
    assert.fieldEquals("Player", id, "gamesStarted", "2");
    assert.fieldEquals("Player", id, "firstSeen", FIRST_TS.toString());
    assert.fieldEquals("Player", id, "lastUpdated", (FIRST_TS + 500).toString());
  });
});
