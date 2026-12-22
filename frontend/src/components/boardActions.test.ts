import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AuthContext } from "../auth/AuthContext";
import GameControls from "./GameControls";

const auth = { isConnected: true, address: "0x0000000000000000000000000000000000000001" } as any;
function render(over: Record<string, unknown>) {
  return renderToStaticMarkup(
    createElement(AuthContext.Provider, { value: auth },
      createElement(GameControls, {
        state: { over: false, won: false, score: 1234 } as any,
        phase: "active",
        isPending: false,
        isWrongChain: false,
        identityStatus: "verified" as any,
        canSubmitScore: true,
        onNewGame: () => {},
        onSubmit: () => {},
        undoAvailable: false,
        onSaveAndNew: () => {},
        onEndAndSave: () => {},
        part: "board",
        ...over,
      } as any)),
  );
}
// The board part's button for a given label, or null.
const button = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>(?:[^<]*<[^>]*>)*${label}</button>`))?.[0] ?? null;

describe("Save & new game (game over, unsaved)", () => {
  it("is the board's button, enabled, and replaces Undo", () => {
    const html = render({ state: { over: true, won: false, score: 1234 } });
    const b = button(html, "Save &amp; new game");
    expect(b).not.toBeNull();
    expect(b).not.toMatch(/disabled/);
    expect(html).not.toContain("End &amp; save");
  });
  it("is disabled while a transaction is pending", () => {
    // While pending the button shows a spinner in place of its label.
    expect(render({ state: { over: true, won: false, score: 1 }, isPending: true })).toMatch(/<button[^>]*disabled=""[^>]*><span class="spinner"/);
  });
});

describe("End & save (mid-game)", () => {
  it("is offered during play, as a small action", () => {
    const html = render({});
    expect(html).toContain("End &amp; save");
    expect(html).not.toContain("Save &amp; new game");
  });
  it("is not offered without a handler, or once the game is over", () => {
    expect(render({ onEndAndSave: undefined })).not.toContain("End &amp; save");
    expect(render({ state: { over: true, won: false, score: 1 } })).not.toContain("End &amp; save");
  });
  it("asks for confirmation with the score (copy in the component; the confirm opens on click)", () => {
    const src = readFileSync(join(__dirname, "GameControls.tsx"), "utf8");
    expect(src).toContain("End this game and save your score of {state.score.toLocaleString()}?");
    expect(src).toContain("Keep playing");
  });
});

describe("expired session then New Game", () => {
  it("shows New Game and no save action once the session is expired (App maps it to idle)", () => {
    const html = render({ phase: "idle", state: { over: true, won: false, score: 1 } });
    expect(button(html, "New Game")).not.toBeNull();
    expect(html).not.toContain("Save &amp; new game");
    expect(html).not.toContain("End &amp; save");
  });
});
