import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  it("after a confirmed save (done) it is New Game, not Play Again", () => {
    expect(boardButton({ ...playing, phase: "done", gameEnded: true }))
      .toEqual({ kind: "new-game", label: "New Game", disabled: false });
  });
  it("is disabled while a transaction is pending", () => {
    expect(boardButton({ ...playing, phase: "idle", hasGame: false, isPending: true })).toMatchObject({ kind: "new-game", disabled: true });
  });
  it("with the Undo flag off, New Game is always the idle button", () => {
    expect(boardButton({ ...playing, phase: "idle", hasGame: false, undoOn: false })).toMatchObject({ kind: "new-game" });
  });
});

describe("expired session: New Game directly, no save", () => {
  // App maps an expired session to phase "idle" (controlPhase), so the board offers New Game and never a save.
  it("a finished unsaved game past the 2 h window shows New Game, not Save & new game", () => {
    expect(boardButton({ ...playing, phase: "idle", gameEnded: true })).toEqual({ kind: "new-game", label: "New Game", disabled: false });
  });
  it("a game in progress past the window also shows New Game", () => {
    expect(boardButton({ ...playing, phase: "idle" })).toMatchObject({ kind: "new-game", disabled: false });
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

describe("game over and not saved: Save & new game", () => {
  const over = { ...playing, gameEnded: true };
  it("out of moves, unsaved: Save & new game, enabled", () => {
    expect(boardButton(over)).toEqual({ kind: "save-new", label: "Save & new game", disabled: false });
  });
  it("won and unsaved: also Save & new game", () => {
    expect(boardButton({ ...over, credits: 0n })).toMatchObject({ kind: "save-new", disabled: false });
  });
  it("disabled while a transaction is pending", () => {
    expect(boardButton({ ...over, isPending: true })).toMatchObject({ kind: "save-new", disabled: true });
  });
  it("while the Rewind/Undo popup is open the button stays as it was in play", () => {
    expect(boardButton({ ...over, reminderOpen: true })).toEqual({ kind: "undo", label: "Undo · 3", disabled: false });
    expect(boardButton({ ...over, reminderOpen: true, credits: 0n })).toMatchObject({ kind: "get-more" });
  });
  it("with the Undo flag off, a game over still offers Save & new game", () => {
    expect(boardButton({ ...over, undoOn: false })).toMatchObject({ kind: "save-new" });
  });
});

describe("transitions across a whole game", () => {
  it("fresh load -> play -> out of moves -> save & new game -> starting", () => {
    expect(boardButton({ ...playing, phase: "idle", hasGame: false }).kind).toBe("new-game");
    expect(boardButton({ ...playing, phase: "starting", hasGame: false }).kind).toBe("starting");
    expect(boardButton(playing).kind).toBe("undo");
    expect(boardButton({ ...playing, gameEnded: true }).kind).toBe("save-new");
    expect(boardButton({ ...playing, phase: "submitting", gameEnded: true }).kind).toBe("saving");
    expect(boardButton({ ...playing, phase: "done", gameEnded: true }).kind).toBe("new-game");
  });
});

describe("App wiring", () => {
  const app = readFileSync(join(__dirname, "../App.tsx"), "utf8");
  const controls = readFileSync(join(__dirname, "../components/GameControls.tsx"), "utf8");

  it("the board passes the popup state, Get more, Save & new game and End & save", () => {
    expect(app).toContain('<GameControls {...controlProps} reminderOpen={reminderOpen} onGetMore={getMore} onSaveAndNew={saveAndNew} onEndAndSave={saveNow} part="board" />');
    expect(app).toContain('const getMore = () => router.push("/?tab=shop&category=power-ups&from=game");');
  });
  it("Save & new game submits through the normal submit flow, then starts a new game once the save is confirmed", () => {
    expect(app).toContain("setStartAfterSave(true);");
    expect(app).toContain('if (startAfterSave && phase === "done" && lastSubmit) { setStartAfterSave(false); void newOrdinaryGame(); }');
  });
  it("a failed save cancels the pending new game", () => {
    expect(app).toContain("if (startAfterSave && error) setStartAfterSave(false);");
  });
  it("an expired session is shown as idle, so New Game starts directly", () => {
    expect(app).toContain('(stuckActive || sessionExpired) ? "idle" :');
  });
  it("the collapsed result pill says Unsaved game · Save it", () => {
    expect(app).toContain('<span className="gos-pill__unsaved">Unsaved game · Save it</span>');
  });
  it("discard is removed everywhere, and nothing leaves a session open without a save", () => {
    expect(app).not.toMatch(/discard/i);
    expect(controls).not.toMatch(/discard/i);
  });
});
