/**
 * Verification gate: unverified players get a few free games, then must verify before starting
 * another. Verified players are never limited, and our own outages never lock anyone out.
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FREE_UNVERIFIED_GAMES, verificationGate } from "./verificationGate";
import { fetchGamesStarted } from "../hooks/useGamesStarted";

describe("verificationGate", () => {
  const gate = (status: Parameters<typeof verificationGate>[0]["status"], canSubmit: boolean, gamesStarted: number | null) =>
    verificationGate({ status, canSubmit, gamesStarted, free: 3 });

  it("defaults to 3 free games", () => expect(FREE_UNVERIFIED_GAMES).toBe(3));

  it("never limits a player who can submit scores", () => {
    expect(gate("verified", true, 0)).toEqual({ kind: "verified" });
    expect(gate("verified", true, 500)).toEqual({ kind: "verified" });
  });

  it("counts down the free games, then blocks", () => {
    expect(gate("unverified", false, 0)).toEqual({ kind: "free", remaining: 3 });
    expect(gate("unverified", false, 2)).toEqual({ kind: "free", remaining: 1 });
    expect(gate("unverified", false, 3)).toEqual({ kind: "blocked", pending: false });
    expect(gate("unverified", false, 40)).toEqual({ kind: "blocked", pending: false });
  });

  it("blocks a player whose scan is still pending, and says so", () => {
    expect(gate("pending", false, 5)).toEqual({ kind: "blocked", pending: true });
  });

  it("blocks a player verified on another wallet (they can't submit from this one)", () => {
    expect(gate("verified", false, 5)).toEqual({ kind: "blocked", pending: false });
  });

  it("doesn't block while identity is loading, or when the game count is unknown", () => {
    expect(gate("loading", false, 99)).toEqual({ kind: "checking" });
    expect(gate("no-wallet", false, 99)).toEqual({ kind: "checking" });
    expect(gate("unverified", false, null)).toEqual({ kind: "free", remaining: 3 });
  });
});

describe("fetchGamesStarted", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });

  it("reads gamesStarted for the lower-cased address", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: { body: string }) => reply({ data: { players: [{ gamesStarted: 4 }] } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchGamesStarted("0xABCdef0000000000000000000000000000000001", "https://sg")).toBe(4);
    expect(fetchMock.mock.calls[0][1].body).toContain('id: \\"0xabcdef0000000000000000000000000000000001\\"');
  });

  it("no Player entity yet means 0 games", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply({ data: { players: [] } })));
    expect(await fetchGamesStarted("0x1", "https://sg")).toBe(0);
  });

  it("falls back to gamesPlayed on a subgraph without gamesStarted", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(reply({ errors: [{ message: "no field gamesStarted" }] }))
      .mockResolvedValueOnce(reply({ data: { players: [{ gamesPlayed: 2 }] } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchGamesStarted("0x1", "https://sg")).toBe(2);
  });

  it("throws on an HTTP failure (the gate then treats the count as unknown)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply({}, false)));
    await expect(fetchGamesStarted("0x1", "https://sg")).rejects.toThrow();
  });
});

vi.mock("../hooks/useGoodDollarIdentity", () => ({ useGoodDollarIdentity: () => ({ startVerification: vi.fn(), isVerifying: false, error: null }) }));
import { VerifyPromptModal } from "../components/PromptModals";

describe("the 'verify to keep playing' pop-up", () => {
  it("explains the free games are used up", () => {
    const html = renderToStaticMarkup(createElement(VerifyPromptModal, { onClose: () => {}, onStarted: () => {}, required: { freeGames: 3, pending: false } }));
    expect(html).toContain("Verify to keep playing");
    expect(html).toContain("played your 3 free games");
    expect(html).toContain("Not now");
  });

  it("tells a player with a pending scan to wait a moment", () => {
    const html = renderToStaticMarkup(createElement(VerifyPromptModal, { onClose: () => {}, onStarted: () => {}, required: { freeGames: 3, pending: true } }));
    expect(html).toContain("can take a few minutes to confirm");
  });

  it("is unchanged as the optional between-games prompt", () => {
    const html = renderToStaticMarkup(createElement(VerifyPromptModal, { onClose: () => {}, onStarted: () => {} }));
    expect(html).toContain("Get verified to earn");
    expect(html).not.toContain("Verify to keep playing");
  });
});

describe("New Game is gated in the app", () => {
  const app = readFileSync(join(__dirname, "../App.tsx"), "utf8");
  it("re-reads the count and blocks before startSession", () => {
    const handler = app.slice(app.indexOf("const handleNewGame = async"), app.indexOf("startSession((newSeed)"));
    expect(handler).toContain("await refreshGamesStarted()");
    expect(handler).toContain('if (g.kind === "blocked")');
    expect(handler).toMatch(/setVerifyRequired\([\s\S]*?\);\s*return;/);
  });
});
