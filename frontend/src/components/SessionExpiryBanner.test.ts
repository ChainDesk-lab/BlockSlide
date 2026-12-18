import { describe, expect, it, vi } from "vitest";
import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionExpiryBanner, SessionExpiredNotice, SessionLeftChip } from "./SessionExpiryBanner";

// Finds the first element in a React tree with a given prop (no DOM or renderer needed).
function findButton(node: unknown): ReactElement<{ onClick?: () => void; disabled?: boolean }> | null {
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<{ children?: unknown; onClick?: () => void; disabled?: boolean }>;
  if (el.type === "button") return el;
  const kids = Array.isArray(el.props.children) ? el.props.children : [el.props.children];
  for (const k of kids) {
    const found = findButton(k);
    if (found) return found;
  }
  return null;
}

describe("SessionExpiryBanner", () => {
  it("says the game expires and shows the countdown", () => {
    const html = renderToStaticMarkup(createElement(SessionExpiryBanner, { secondsLeft: 14 * 60 + 32, onSave: () => {}, busy: false }));
    expect(html).toContain("Your game expires in 15 min. Save your score now");
    expect(html).toContain("14:32 left");
    expect(html).toContain("Save now");
    expect(html).toContain('role="status"');
  });

  it("Save now calls onSave once per tap", () => {
    const onSave = vi.fn();
    const tree = SessionExpiryBanner({ secondsLeft: 600, onSave, busy: false });
    const button = findButton(tree)!;
    button.props.onClick?.();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("is disabled while a submit is already in flight, so it can't double-submit", () => {
    const tree = SessionExpiryBanner({ secondsLeft: 600, onSave: () => {}, busy: true });
    expect(findButton(tree)!.props.disabled).toBe(true);
  });

  it("is non-blocking: it renders as a plain status line, not a modal", () => {
    const html = renderToStaticMarkup(createElement(SessionExpiryBanner, { secondsLeft: 600, onSave: () => {}, busy: false }));
    expect(html).not.toContain("modal");
  });
});

describe("SessionLeftChip", () => {
  it("shows the session time left", () => {
    const html = renderToStaticMarkup(createElement(SessionLeftChip, { secondsLeft: 2 * 60 * 60 - 95 * 60 }));
    expect(html).toContain("Session 25:00 left");
  });
});

describe("SessionExpiredNotice", () => {
  it("says the session expired and offers Start a new game", () => {
    const html = renderToStaticMarkup(createElement(SessionExpiredNotice, { onNewGame: () => {} }));
    expect(html).toContain("session expired");
    expect(html).toContain("Start a new game");
    expect(html).toContain('role="alert"');
  });
  it("Start a new game calls onNewGame", () => {
    const onNewGame = vi.fn();
    const button = findButton(SessionExpiredNotice({ onNewGame }))!;
    button.props.onClick?.();
    expect(onNewGame).toHaveBeenCalledTimes(1);
  });
});
