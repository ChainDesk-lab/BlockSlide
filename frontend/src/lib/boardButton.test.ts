import { describe, expect, it } from "vitest";
import { boardButton, type BoardButtonInput } from "./boardButton";

// Base: a game in progress with Undo on and credits. Each test changes one thing.
const playing: BoardButtonInput = {
  phase: "active", hasGame: true, gameEnded: false, undoOn: true,
  credits: 3n, canUndo: true, undoPending: false, isPending: false, reminderOpen: false,
};

describe("no game in progress: New Game", () => {
  it("fresh load (idle, no game) shows an enabled New Game", () => {
    expect(boardButton({ ...playing, phase: "idle", hasGame: false, undoOn: false, credits: null, canUndo: false }))
      .toEqual({ kind: "new-game", label: "New Game", disabled: false });
  });
  it("after a confirmed save (done) it is New Game again, not Play Again", () => {
    expect(boardButton({ ...playing, phase: "done", gameEnded: true }))
      .toEqual({ kind: "new-game", label: "New Game", disabled: false });
  });
  it("is disabled while a transaction is pending", () => {
    expect(boardButton({ ...playing, phase: "idle", hasGame: false, isPending: true })).toMatchObject({ kind: "new-game", disabled: true });
  });
  it("an expired session unlocks New Game (idle) even with a board", () => {
    expect(boardButton({ ...playing, phase: "idle" })).toMatchObject({ kind: "new-game", disabled: false });
  });
  it("with the Undo flag off, New Game is always the idle button", () => {
    expect(boardButton({ ...playing, phase: "idle", hasGame: false, undoOn: false })).toMatchObject({ kind: "new-game" });
  });
});

describe("starting and saving", () => {
  it("starting shows a disabled Starting button", () => {
    expect(boardButton({ ...playing, phase: "starting", hasGame: false })).toMatchObject({ kind: "starting", disabled: true });
  });
  it("submitting or finalizing shows a disabled Saving button, never New Game", () => {
    expect(boardButton({ ...playing, phase: "submitting", gameEnded: true })).toMatchObject({ kind: "saving", label: "Saving…", disabled: true });
    expect(boardButton({ ...playing, phase: "finalizing", gameEnded: true })).toMatchObject({ kind: "saving", disabled: true });
  });
});

describe("game in progress: Undo · N", () => {
  it("shows Undo with the credit count and is enabled with a move to take back", () => {
    expect(boardButton(playing)).toEqual({ kind: "undo", label: "Undo · 3", disabled: false });
  });
  it("is disabled with no move to take back, while pending, while loading, or while saving", () => {
    expect(boardButton({ ...playing, canUndo: false })).toMatchObject({ kind: "undo", disabled: true });
    expect(boardButton({ ...playing, undoPending: true })).toMatchObject({ kind: "undo", disabled: true });
    expect(boardButton({ ...playing, credits: null })).toEqual({ kind: "undo", label: "Undo · …", disabled: true });
    expect(boardButton({ ...playing, isPending: true })).toMatchObject({ kind: "undo", disabled: true });
  });
  it("with the Undo flag off, play shows no button", () => {
    expect(boardButton({ ...playing, undoOn: false })).toEqual({ kind: "hidden", label: null, disabled: true });
  });
  it("with no local game on a live session, nothing is shown (the placeholder explains)", () => {
    expect(boardButton({ ...playing, hasGame: false })).toEqual({ kind: "hidden", label: null, disabled: true });
  });
});

describe("zero credits: Undo · Get more", () => {
  it("opens the Shop, enabled even with no move yet", () => {
    expect(boardButton({ ...playing, credits: 0n, canUndo: false })).toEqual({ kind: "get-more", label: "Undo · Get more", disabled: false });
  });
});

describe("out of moves", () => {
  const over = { ...playing, gameEnded: true };
  it("game over and unsaved: disabled Unsaved game until saved or discarded", () => {
    expect(boardButton(over)).toEqual({ kind: "unsaved", label: "Unsaved game", disabled: true });
  });
  it("won and unsaved is also Unsaved game", () => {
    expect(boardButton({ ...over, credits: 0n })).toMatchObject({ kind: "unsaved", disabled: true });
  });
  it("while the Rewind/Undo popup is open the button stays as it was in play", () => {
    expect(boardButton({ ...over, reminderOpen: true })).toEqual({ kind: "undo", label: "Undo · 3", disabled: false });
    expect(boardButton({ ...over, reminderOpen: true, credits: 0n })).toMatchObject({ kind: "get-more" });
  });
  it("with the Undo flag off, a game over is still Unsaved game, not New Game", () => {
    expect(boardButton({ ...over, undoOn: false })).toMatchObject({ kind: "unsaved", disabled: true });
  });
});

describe("transitions across a whole game", () => {
  it("fresh load -> play -> out of moves -> save -> New Game", () => {
    const fresh: BoardButtonInput = { ...playing, phase: "idle", hasGame: false, gameEnded: false };
    expect(boardButton(fresh).kind).toBe("new-game");
    expect(boardButton({ ...playing, phase: "starting", hasGame: false }).kind).toBe("starting");
    expect(boardButton(playing).kind).toBe("undo");
    expect(boardButton({ ...playing, gameEnded: true }).kind).toBe("unsaved");
    expect(boardButton({ ...playing, phase: "submitting", gameEnded: true }).kind).toBe("saving");
    expect(boardButton({ ...playing, phase: "done", gameEnded: true }).kind).toBe("new-game");
  });
  it("discard returns an unsaved game to New Game (idle)", () => {
    expect(boardButton({ ...playing, phase: "idle", hasGame: false, gameEnded: false }).kind).toBe("new-game");
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("App wiring for the board button", () => {
  const app = readFileSync(join(__dirname, "../App.tsx"), "utf8");
  it("the board passes the popup state, Get more and discard", () => {
    expect(app).toContain("<GameControls {...controlProps} reminderOpen={reminderOpen} onGetMore={getMore} onDiscard={discardUnsaved} part=\"board\" />");
    expect(app).toContain('const getMore = () => router.push("/?tab=shop&category=power-ups&from=game");');
  });
  it("discard clears the local run and returns the session phase to idle", () => {
    expect(app).toContain("const discardUnsaved = () => { clearGame(); reset(); };");
  });
  it("the collapsed result pill says Unsaved game · Save it", () => {
    expect(app).toContain('<span className="gos-pill__unsaved">Unsaved game · Save it</span>');
  });
});
