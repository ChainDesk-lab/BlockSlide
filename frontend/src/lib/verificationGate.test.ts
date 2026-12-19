/**
 * Verification gate: unverified players get a few free games, then must verify before starting
 * another. Verified players are never limited, and our own outages never lock anyone out.
 */
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FREE_UNVERIFIED_GAMES, verificationGate, combinedGamesStarted, localGamesStarted, recordGameStarted,
} from "./verificationGate";
import { fetchGamesStarted, GAMES_STARTED_TIMEOUT_MS } from "../hooks/useGamesStarted";

/** A subgraph reply, as fetch would resolve it. */
const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });

/** A working localStorage, backed by a Map. */
function memoryStorage() {
  const store = new Map<string, string>();
  return { store, storage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } };
}

/** A localStorage that refuses everything, like a blocked or full one. */
const brokenStorage = {
  getItem: () => { throw new DOMException("denied", "SecurityError"); },
  setItem: () => { throw new DOMException("full", "QuotaExceededError"); },
};

/** A game seed, as startSession hands it to the New Game callback. */
const seed = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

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

describe("combining the subgraph's count with this device's", () => {
  it("takes the higher of the two", () => {
    expect(combinedGamesStarted(1, 3)).toBe(3); // games never submitted: this device saw more
    expect(combinedGamesStarted(5, 2)).toBe(5); // games on other devices: the subgraph saw more
    expect(combinedGamesStarted(0, 0)).toBe(0);
  });

  it("an unknown subgraph count falls back to this device's, and stays unknown if that's 0", () => {
    expect(combinedGamesStarted(null, 4)).toBe(4);
    expect(combinedGamesStarted(null, 0)).toBeNull();
  });

  it("the gate blocks on either count, and fails open when neither knows anything", () => {
    const gate = (subgraph: number | null, local: number) =>
      verificationGate({ status: "unverified", canSubmit: false, gamesStarted: combinedGamesStarted(subgraph, local), free: 3 });
    expect(gate(0, 3)).toEqual({ kind: "blocked", pending: false });    // never submits, same device
    expect(gate(3, 0)).toEqual({ kind: "blocked", pending: false });    // submits, on a new device
    expect(gate(null, 3)).toEqual({ kind: "blocked", pending: false }); // subgraph down, this device knows
    expect(gate(1, 2)).toEqual({ kind: "free", remaining: 1 });
    expect(gate(null, 0)).toEqual({ kind: "free", remaining: 3 });      // unknown: fail open
  });
});

describe("this device's count", () => {
  const addr = "0xAbCdEf0000000000000000000000000000000003";
  let store: Map<string, string>;
  beforeEach(() => {
    const mem = memoryStorage();
    store = mem.store;
    vi.stubGlobal("localStorage", mem.storage);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("counts each new game, per lower-cased address", () => {
    expect(localGamesStarted(addr)).toBe(0);
    recordGameStarted(addr, seed(1));
    recordGameStarted(addr.toLowerCase(), seed(2));
    expect(localGamesStarted(addr)).toBe(2);
    expect(localGamesStarted(addr.toLowerCase())).toBe(2);
    expect([...store.keys()]).toEqual([`blockslide_games_started_${addr.toLowerCase()}`]);
    expect(localGamesStarted("0x0000000000000000000000000000000000000009")).toBe(0); // another wallet
  });

  it("doesn't count a resumed session again: it comes back with the same seed", () => {
    recordGameStarted(addr, seed(1));
    recordGameStarted(addr, seed(1));
    recordGameStarted(addr, seed(2));
    expect(localGamesStarted(addr)).toBe(2);
  });

  it("starts again from 0 on a corrupt stored value", () => {
    store.set(`blockslide_games_started_${addr.toLowerCase()}`, "{not json");
    expect(localGamesStarted(addr)).toBe(0);
    recordGameStarted(addr, seed(1));
    expect(localGamesStarted(addr)).toBe(1);
  });

  it("a broken localStorage never throws, and counts nothing", () => {
    vi.stubGlobal("localStorage", brokenStorage);
    expect(() => recordGameStarted(addr, seed(1))).not.toThrow();
    expect(localGamesStarted(addr)).toBe(0);
  });

  it("a full localStorage never throws, and keeps the count it has", () => {
    recordGameStarted(addr, seed(1));
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: brokenStorage.setItem });
    expect(() => recordGameStarted(addr, seed(2))).not.toThrow();
    expect(localGamesStarted(addr)).toBe(1);
  });

  it("a localStorage that throws when touched, or doesn't exist, never throws either", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() { throw new DOMException("denied", "SecurityError"); },
    });
    try {
      expect(() => recordGameStarted(addr, seed(1))).not.toThrow();
      expect(localGamesStarted(addr)).toBe(0);
    } finally {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
    // No localStorage at all, as in a server render.
    expect(() => recordGameStarted(addr, seed(1))).not.toThrow();
    expect(localGamesStarted(addr)).toBe(0);
  });

  it("without an address there's nothing to count", () => {
    expect(() => recordGameStarted(undefined, seed(1))).not.toThrow();
    expect(localGamesStarted(undefined)).toBe(0);
    expect(store.size).toBe(0);
  });
});

describe("useGamesStarted", () => {
  const addr = "0xAbCdEf0000000000000000000000000000000002";
  beforeEach(() => {
    // No real network in tests: each test stubs the subgraph's replies.
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("no network in tests"); }));
    vi.stubGlobal("localStorage", memoryStorage().storage);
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

  it("this device's count survives a reload of the hook", async () => {
    expect((await load()).gamesStarted).toBeNull(); // nothing counted yet, and no subgraph: unknown
    recordGameStarted(addr, seed(1));
    recordGameStarted(addr, seed(2));
    expect((await load()).gamesStarted).toBe(2); // a fresh page load reads it back
    expect((await load()).gamesStarted).toBe(2);
  });

  it("New Game's re-read takes the higher of the subgraph's and this device's count", async () => {
    for (const n of [1, 2, 3]) recordGameStarted(addr, seed(n));
    const hook = await load("https://sg");
    vi.stubGlobal("fetch", vi.fn(async () => reply({ data: { players: [{ gamesStarted: 1 }] } })));
    expect(await hook.refresh()).toBe(3); // the subgraph saw 1; this device started 3
    vi.stubGlobal("fetch", vi.fn(async () => reply({ data: { players: [{ gamesStarted: 7 }] } })));
    expect(await hook.refresh()).toBe(7); // the subgraph takes over once it counts more
  });

  it("when the subgraph times out, this device's count still applies", async () => {
    for (const n of [1, 2, 3]) recordGameStarted(addr, seed(n));
    const hook = await load("https://sg");
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const done = hook.refresh();
    await vi.advanceTimersByTimeAsync(GAMES_STARTED_TIMEOUT_MS);
    const n = await done;
    expect(n).toBe(3);
    expect(verificationGate({ status: "unverified", canSubmit: false, gamesStarted: n }))
      .toEqual({ kind: "blocked", pending: false });
  });

  it("renders, and counts nothing, with a broken localStorage", async () => {
    vi.stubGlobal("localStorage", brokenStorage);
    const hook = await load();
    expect(hook.gamesStarted).toBeNull();
    expect(await hook.refresh()).toBeNull();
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
    const handler = app.slice(app.indexOf("const handleNewGame = async"), app.indexOf("startSession(async (newSeed)"));
    expect(handler).toContain("await refreshGamesStarted()");
    expect(handler).toContain('if (g.kind === "blocked")');
    expect(handler).toMatch(/setVerifyRequired\([\s\S]*?\);\s*return;/);
  });

  it("a re-read that fails or times out counts as unknown, not as an older cached count", () => {
    const handler = app.slice(app.indexOf("const handleNewGame = async"), app.indexOf("startSession(async (newSeed)"));
    expect(handler).toContain("gamesStarted: fresh });");
    expect(handler).not.toContain("fresh ??");
  });

  it("counts the game on this device once its seed is ready, for unverified players only", () => {
    const callback = app.slice(app.indexOf("startSession(async (newSeed)"), app.indexOf("const handleSubmit"));
    expect(callback).toContain("if (gated && address) recordGameStarted(address, newSeed);");
    expect(callback.indexOf("recordGameStarted(")).toBeLessThan(callback.indexOf("startNewGame(newSeed, bestOnChain)"));
    expect(app).toContain('const gated = !isVerifiedForSubmission && identityStatus !== "loading" && identityStatus !== "no-wallet";');
  });
});
