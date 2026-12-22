import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { GameState } from "./gameLogic";
import { emptyCellCount, tightBoardText, undoPriceText, undoReminderKind } from "./undoReminders";

const src = (f: string) => readFileSync(join(__dirname, f), "utf8");

function game(over: Partial<GameState> & { empty?: number }): GameState {
  const size = 16;
  const empty = over.empty ?? 6;
  const board = Array.from({ length: size }, (_, i) => (i < empty ? 0 : 2));
  return { board, score: 0, highestTile: 2, moveCount: 5, over: false, won: false, newTiles: [], mergedTiles: [], currentCombo: 0, maxCombo: 0, ...over } as GameState;
}
const base = { enabled: true, sessionExpired: false, stuckActive: false, rewindOffer: false };

describe("undoReminderKind", () => {
  it("is off when Undo is off, while credits load, or in an expired or stuck session", () => {
    expect(undoReminderKind({ ...base, enabled: false, state: game({ over: true }), credits: 2n })).toBeNull();
    expect(undoReminderKind({ ...base, state: game({ over: true }), credits: null })).toBeNull();
    expect(undoReminderKind({ ...base, sessionExpired: true, state: game({ over: true }), credits: 2n })).toBeNull();
    expect(undoReminderKind({ ...base, stuckActive: true, state: game({ over: true }), credits: 2n })).toBeNull();
  });

  it("out of moves with a Rewind on offer: the Rewind popup", () => {
    expect(undoReminderKind({ ...base, rewindOffer: true, state: game({ over: true }), credits: 2n })).toBe("out-of-moves-credits");
  });

  it("out of moves with 1 credit (short of a Rewind): the get-more popup", () => {
    expect(undoReminderKind({ ...base, state: game({ over: true }), credits: 1n })).toBe("out-of-moves-short");
  });

  it("out of moves with enough credits but no Rewind on offer: straight to game over", () => {
    expect(undoReminderKind({ ...base, state: game({ over: true }), credits: 5n, rewindUsed: true })).toBeNull();
  });

  it("after a Rewind was used, 0 credits still gets the Get Undo popup, and 1 credit gets nothing", () => {
    expect(undoReminderKind({ ...base, state: game({ over: true }), credits: 0n, rewindUsed: true })).toBe("out-of-moves-no-credits");
    expect(undoReminderKind({ ...base, state: game({ over: true }), credits: 1n, rewindUsed: true })).toBeNull();
  });

  it("out of moves with no credits and no Rewind used: the get-two popup (Rewind needs 2)", () => {
    expect(undoReminderKind({ ...base, state: game({ over: true }), credits: 0n })).toBe("out-of-moves-short");
  });

  it("a won game never gets a reminder", () => {
    expect(undoReminderKind({ ...base, state: game({ over: true, won: true }), credits: 3n })).toBeNull();
  });

  it("one or two empty cells with credits: the tight-board hint; not with none or more than two", () => {
    expect(undoReminderKind({ ...base, state: game({ empty: 2 }), credits: 1n })).toBe("tight-board");
    expect(undoReminderKind({ ...base, state: game({ empty: 1 }), credits: 4n })).toBe("tight-board");
    expect(undoReminderKind({ ...base, state: game({ empty: 3 }), credits: 4n })).toBeNull();
    expect(undoReminderKind({ ...base, state: game({ empty: 1 }), credits: 0n })).toBeNull();
  });
});

describe("copy and counts", () => {
  it("counts empty cells", () => {
    expect(emptyCellCount([0, 2, 0, 4, 0])).toBe(3);
  });

  it("pluralises the Undo count", () => {
    expect(tightBoardText(1n)).toBe("Tight board! You have 1 Undo if you need them");
    expect(tightBoardText(3n)).toBe("Tight board! You have 3 Undos if you need them");
  });

  it("names the price from the chain, and nothing while it is unknown", () => {
    expect(undoPriceText(undefined)).toBeNull();
    expect(undoPriceText(50n * 10n ** 18n)).toBe("50 G$");
  });

  it("no emoji in any reminder copy", () => {
    const copy = [tightBoardText(2n), "Out of moves! Use an Undo to step back and keep going.", "Undo lets you take back a move."];
    for (const c of copy) expect(/\p{Extended_Pictographic}/u.test(c)).toBe(false);
  });
});

describe("wiring in App", () => {
  const app = src("../App.tsx");

  it("each reminder is recorded per game and never repeats", () => {
    expect(app).toContain("const remindedRef = useRef<Set<string>>(new Set());");
    expect(app).toContain("if (remindedRef.current.has(key)) return;");
    expect(app).toContain("remindedRef.current.add(key);");
  });

  it("the game-over sheet waits while the out-of-moves popup is open", () => {
    expect(app.match(/sheetStage && !reminderOpen/g)).toHaveLength(2);
  });

  it("the tight-board hint is a queued toast, never an overlay on the board", () => {
    expect(app).toContain("showToast(tightBoardText(undosLeft ?? 0n), \"info\")");
    expect(app).not.toContain("TightBoardHint");
    expect(app).toContain("openReminder.kind !== \"tight-board\"");
  });

  it("notifications wait while a move is in progress", () => {
    expect(app).toContain("setNotificationsGated(!gameEnded);");
    expect(app).toContain("setTimeout(() => setNotificationsGated(false), MOVE_PAUSE_MS);");
  });

  it("Get Undo opens the Shop on the power-ups tab and marks the way back", () => {
    expect(app).toContain("router.push(\"/?tab=shop&category=power-ups&from=game\")");
    expect(src("../components/Shop.tsx")).toContain("Back to your game");
  });
});
