/**
 * Verification gate: unverified players get a few free games, then must verify before starting
 * another. Verified players are never limited, and our own outages never lock anyone out.
 */
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FREE_UNVERIFIED_GAMES, verificationGate } from "./verificationGate";
import { fetchGamesStarted, GAMES_STARTED_TIMEOUT_MS } from "../hooks/useGamesStarted";

/** A subgraph reply, as fetch would resolve it. */
const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });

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

  it("an HTTP failure counts as unknown, never as an error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply({}, false)));
    await expect(fetchGamesStarted("0x1", "https://sg")).resolves.toBeNull();
  });

  it("a network error counts as unknown", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(fetchGamesStarted("0x1", "https://sg")).resolves.toBeNull();
  });
});

describe("fetchGamesStarted: the 3 s timeout", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("waits 3 s by default", () => expect(GAMES_STARTED_TIMEOUT_MS).toBe(3_000));

  it("aborts the request after 3 s, and the count is unknown", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }));
    const result = fetchGamesStarted("0x1", "https://sg");
    await vi.advanceTimersByTimeAsync(GAMES_STARTED_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await expect(result).resolves.toBeNull();
  });

  it("settles at 3 s even if the request ignores the abort", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const result = fetchGamesStarted("0x1", "https://sg");
    await vi.advanceTimersByTimeAsync(GAMES_STARTED_TIMEOUT_MS);
    await expect(result).resolves.toBeNull();
  });

  it("one 3 s budget covers the gamesPlayed fallback too", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(reply({ errors: [{ message: "no field gamesStarted" }] })), 2_000)))
      .mockImplementationOnce(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    const result = fetchGamesStarted("0x1", "https://sg");
    await vi.advanceTimersByTimeAsync(GAMES_STARTED_TIMEOUT_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expect(result).resolves.toBeNull();
  });

  it("an answer inside the 3 s is used as normal", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => setTimeout(() => resolve(reply({ data: { players: [{ gamesStarted: 2 }] } })), 2_500))));
    const result = fetchGamesStarted("0x1", "https://sg");
    await vi.advanceTimersByTimeAsync(2_500);
    await expect(result).resolves.toBe(2);
  });
});

describe("useGamesStarted", () => {
  const addr = "0xAbCdEf0000000000000000000000000000000002";
  beforeEach(() => {
    // No real network in tests: each test stubs the subgraph's replies.
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("no network in tests"); }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  /** Loads the hook as a page load would: fresh modules and query cache, nothing kept in memory. */
  async function load(subgraphUrl = "") {
    vi.stubEnv("NEXT_PUBLIC_SUBGRAPH_URL", subgraphUrl);
    vi.resetModules();
    const [{ useGamesStarted }, rq, server, react] = await Promise.all([
      import("../hooks/useGamesStarted"),
      import("@tanstack/react-query"),
      import("react-dom/server"),
      import("react"),
    ]);
    const out: { hook?: ReturnType<typeof useGamesStarted> } = {};
    function Probe() {
      out.hook = useGamesStarted(addr);
      return null;
    }
    server.renderToStaticMarkup(react.createElement(rq.QueryClientProvider, { client: new rq.QueryClient() }, react.createElement(Probe)));
    if (!out.hook) throw new Error("the hook didn't render");
    return out.hook;
  }

  it("New Game's re-read gives up after 3 s and fails open", async () => {
    const hook = await load("https://sg");
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {}))); // the subgraph never answers
    let settled: number | null | undefined;
    const done = hook.refresh().then((n) => { settled = n; });
    await vi.advanceTimersByTimeAsync(GAMES_STARTED_TIMEOUT_MS - 1);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(settled).toBeNull();
    expect(verificationGate({ status: "unverified", canSubmit: false, gamesStarted: settled ?? null }))
      .toEqual({ kind: "free", remaining: FREE_UNVERIFIED_GAMES });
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

  it("a re-read that fails or times out counts as unknown, not as an older cached count", () => {
    const handler = app.slice(app.indexOf("const handleNewGame = async"), app.indexOf("startSession((newSeed)"));
    expect(handler).toContain("gamesStarted: fresh });");
    expect(handler).not.toContain("fresh ??");
  });
});
