/**
 * Preview read-only Redis: who may write, what a refused write does, that reads still work, that
 * production is untouched, and that each write path refuses (store functions and route wrappers).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  PREVIEW_NOT_SAVED,
  PreviewReadOnlyError,
  REDIS_WRITE_COMMANDS,
  guardRedisClient,
  isPreviewReadOnlyError,
  redisWritesAllowed,
  runPreviewScope,
} from "./previewReadOnly";
import { showPreviewBanner } from "./previewBanner";
import { previewWritesGuard } from "../../app/api/_lib/previewGuard";
import { addCampaignPayout } from "./campaignPayoutStore";
import { checkCampaignPayouts } from "./ledger/payouts";
import { claimEntry, claimPost, releasePost, saveEntry } from "./xCampaignStore";
import { createAdminSession } from "./adminSession";
import { saveNewChallenge, setScanCursor, claimSignature, cacheGame } from "./challengeStore";
import { claimInvitees, savePayout, reserveInvitees } from "./referralStore";
import { acquireLedgerLock, addHashEntry, createLedgerIfMissing, saveLedger } from "./ledger/store";
import type { CampaignPayout } from "./campaignPayouts";

const ROOT = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** A fake node-redis client: every write and read is recorded, so a test can prove a write never got through. */
function fakeClient() {
  const sent: string[] = [];
  const client: Record<string, unknown> = {
    isReady: true,
    get value() { return "v"; },
  };
  for (const cmd of REDIS_WRITE_COMMANDS) {
    client[cmd] = vi.fn((..._args: unknown[]) => { sent.push(cmd); return Promise.resolve("OK"); });
  }
  client.get = vi.fn(async () => null);
  client.hGet = vi.fn(async () => null);
  client.hGetAll = vi.fn(async () => ({}));
  client.multi = vi.fn(() => {
    const queued: string[] = [];
    const m: Record<string, unknown> = {};
    for (const cmd of REDIS_WRITE_COMMANDS) m[cmd] = (..._a: unknown[]) => { queued.push(cmd); return m; };
    m.exec = vi.fn(async () => { sent.push("multi.exec"); return []; });
    return m;
  });
  return { client: client as never, sent, raw: client };
}

const ENV_KEYS = ["VERCEL_ENV", "PREVIEW_REDIS_WRITES"] as const;
let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});
const setEnv = (vercel: string | undefined, flag?: string) => {
  if (vercel === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = vercel;
  if (flag === undefined) delete process.env.PREVIEW_REDIS_WRITES; else process.env.PREVIEW_REDIS_WRITES = flag;
};

const payout = (over: Partial<CampaignPayout> = {}): CampaignPayout => ({
  id: "feedback:0xabc", kind: "feedback", payTo: "0x1111111111111111111111111111111111111111",
  amountG: 100, status: "pending", createdAt: 1, ...over,
});

describe("who may write", () => {
  it("production always may; every other deployment may not, unless the Preview flag is 1", () => {
    expect(redisWritesAllowed({ VERCEL_ENV: "production" })).toBe(true);
    expect(redisWritesAllowed({ VERCEL_ENV: "preview" })).toBe(false);
    expect(redisWritesAllowed({ VERCEL_ENV: "development" })).toBe(false);
    expect(redisWritesAllowed({})).toBe(false); // unset counts as non-production
    expect(redisWritesAllowed({ VERCEL_ENV: "preview", PREVIEW_REDIS_WRITES: "0" })).toBe(false);
    expect(redisWritesAllowed({ VERCEL_ENV: "preview", PREVIEW_REDIS_WRITES: "1" })).toBe(true);
  });

  it("reads the real environment when no env object is given", () => {
    setEnv("preview");
    expect(redisWritesAllowed()).toBe(false);
    setEnv("production");
    expect(redisWritesAllowed()).toBe(true);
  });
});

describe("guardRedisClient", () => {
  it("hands back the client itself where writes are allowed (production is unchanged)", () => {
    const { client } = fakeClient();
    expect(guardRedisClient(client as object, true)).toBe(client);
  });

  it("refuses every write command before it is sent, with PreviewReadOnlyError", async () => {
    for (const cmd of REDIS_WRITE_COMMANDS) {
      const { client, sent, raw } = fakeClient();
      const guarded = guardRedisClient(client as object, false) as Record<string, (...a: unknown[]) => Promise<unknown>>;
      const err = await guarded[cmd]("k", "v").then(() => null, (e: unknown) => e);
      expect(isPreviewReadOnlyError(err), cmd).toBe(true);
      expect((err as PreviewReadOnlyError).message).toBe(PREVIEW_NOT_SAVED);
      expect((err as PreviewReadOnlyError).command).toBe(cmd);
      expect(sent, cmd).toEqual([]);
      expect((raw[cmd] as ReturnType<typeof vi.fn>).mock.calls.length, cmd).toBe(0);
    }
  });

  it("refuses a write without throwing synchronously (so .catch() chains still work)", () => {
    const { client } = fakeClient();
    const guarded = guardRedisClient(client as object, false) as unknown as { setEx: (...a: unknown[]) => Promise<unknown> };
    let p: Promise<unknown> | undefined;
    expect(() => { p = guarded.setEx("k", 1, "v"); }).not.toThrow();
    return expect(p!.catch((e: unknown) => isPreviewReadOnlyError(e))).resolves.toBe(true);
  });

  it("lets reads through, with the client as this", async () => {
    const { client } = fakeClient();
    const guarded = guardRedisClient(client as object, false) as unknown as { get: (k: string) => Promise<unknown>; isReady: boolean; hGetAll: (k: string) => Promise<unknown>; value: string };
    expect(await guarded.get("k")).toBeNull();
    expect(await guarded.hGetAll("h")).toEqual({});
    expect(guarded.isReady).toBe(true);
    expect(guarded.value).toBe("v");
  });

  it("refuses a transaction: queued commands are accepted, exec is refused and nothing is sent", async () => {
    const { client, sent } = fakeClient();
    const guarded = guardRedisClient(client as object, false) as unknown as { multi: () => { set: (...a: unknown[]) => unknown; exec: () => Promise<unknown> } };
    const tx = guarded.multi();
    expect(tx.set("k", "v")).toBeDefined();
    const err = await tx.exec().then(() => null, (e: unknown) => e);
    expect(isPreviewReadOnlyError(err)).toBe(true);
    expect(sent).toEqual([]);
  });

  it("a refused transaction builder is not a thenable (await does not run it)", async () => {
    const { client } = fakeClient();
    const guarded = guardRedisClient(client as object, false) as unknown as { multi: () => unknown };
    const tx = guarded.multi();
    await expect(Promise.resolve(tx)).resolves.toBe(tx);
  });
});

describe("request scope", () => {
  it("records each refused write made inside the scope, including one a caller swallows", async () => {
    const { client } = fakeClient();
    const guarded = guardRedisClient(client as object, false) as unknown as { hSetNX: (...a: unknown[]) => Promise<unknown> };
    const run = await runPreviewScope(async () => {
      await guarded.hSetNX("h", "f", "v").catch(() => null); // the caller swallows it
      return "answer";
    });
    expect(run.value).toBe("answer");
    expect(run.blocked).toEqual(["hSetNX"]);
  });

  it("reports a thrown error instead of throwing it", async () => {
    const run = await runPreviewScope(async () => { throw new Error("boom"); });
    expect((run.error as Error).message).toBe("boom");
  });
});

describe("POST route wrapper", () => {
  it("runs the handler unchanged in production", async () => {
    setEnv("production");
    const handler = vi.fn(async () => new Response("ok", { status: 200 }));
    const res = await previewWritesGuard(handler)();
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("answers 503 'Preview: not saved' when the request tried to write, even if the handler caught it", async () => {
    setEnv("preview");
    const { client } = fakeClient();
    const guarded = guardRedisClient(client as object) as unknown as { hSetNX: (...a: unknown[]) => Promise<unknown> };
    const handler = async () => {
      try { await guarded.hSetNX("h", "f", "v"); } catch { /* the route's own catch */ }
      return new Response(JSON.stringify({ ok: true }), { status: 200 }); // would pretend success
    };
    const res = await previewWritesGuard(handler)();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "preview_read_only", message: "Preview: not saved" });
  });

  it("passes a normal answer through when nothing was written", async () => {
    setEnv("preview");
    const res = await previewWritesGuard(async () => new Response("read", { status: 200 }))();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("read");
  });

  it("rethrows an ordinary error (not a Preview refusal)", async () => {
    setEnv("preview");
    await expect(previewWritesGuard(async () => { throw new Error("bad input"); })()).rejects.toThrow("bad input");
  });
});

describe("write paths refuse in a Preview (store functions, the real code)", () => {
  beforeEach(() => setEnv("preview"));

  it("campaign payouts: adding a payout is refused and nothing is sent", async () => {
    const { client, sent } = fakeClient();
    const guarded = guardRedisClient(client as object, false) as never;
    await expect(addCampaignPayout(guarded, payout())).rejects.toBeInstanceOf(PreviewReadOnlyError);
    expect(sent).toEqual([]);
  });

  it("X campaign: claiming, saving, claiming a post and releasing a post are all refused", async () => {
    const { client, sent } = fakeClient();
    const guarded = guardRedisClient(client as object, false) as never;
    const entry = { wallet: "0x1111111111111111111111111111111111111111" } as never;
    await expect(claimEntry(guarded, entry)).rejects.toBeInstanceOf(PreviewReadOnlyError);
    await expect(saveEntry(guarded, entry)).rejects.toBeInstanceOf(PreviewReadOnlyError);
    await expect(claimPost(guarded, "123", "0x1")).rejects.toBeInstanceOf(PreviewReadOnlyError);
    await expect(releasePost(guarded, "123")).rejects.toBeInstanceOf(PreviewReadOnlyError);
    expect(sent).toEqual([]);
  });

  it("admin session: creating a session is refused", async () => {
    const { client, sent } = fakeClient();
    await expect(createAdminSession(guardRedisClient(client as object, false) as never, "0x1111111111111111111111111111111111111111")).rejects.toBeInstanceOf(PreviewReadOnlyError);
    expect(sent).toEqual([]);
  });

  it("challenges: saving a challenge, claiming a signature, moving the scan cursor and caching a game are refused", async () => {
    const { client, sent } = fakeClient();
    const guarded = guardRedisClient(client as object, false) as never;
    await expect(saveNewChallenge(guarded, { id: "c1", createdAt: 1 } as never)).rejects.toBeInstanceOf(PreviewReadOnlyError);
    await expect(claimSignature(guarded, "0xabc" as never, "c1")).rejects.toBeInstanceOf(PreviewReadOnlyError);
    await expect(setScanCursor(guarded, 5n)).rejects.toBeInstanceOf(PreviewReadOnlyError);
    await expect(cacheGame(guarded, "0xtx", "v")).rejects.toBeInstanceOf(PreviewReadOnlyError);
    expect(sent).toEqual([]);
  });

  it("referrals: saving a payout, reserving and claiming invitees are refused", async () => {
    const { client, sent } = fakeClient();
    const guarded = guardRedisClient(client as object, false) as never;
    await expect(savePayout(guarded, { id: "p1" } as never)).rejects.toBeInstanceOf(PreviewReadOnlyError);
    await expect(reserveInvitees(guarded, ["0x1"], "p1")).rejects.toBeInstanceOf(PreviewReadOnlyError);
    await expect(claimInvitees(guarded, ["0x1"], "p1")).rejects.toBeInstanceOf(PreviewReadOnlyError);
    expect(sent).toEqual([]);
  });

  it("ledger refresh (a GET path) degrades: the save reports unavailable and the lock is not taken", async () => {
    const { client, sent } = fakeClient();
    const guarded = guardRedisClient(client as object, false) as never;
    expect(await acquireLedgerLock(guarded, 60)).toBe(false);
    // The stored value (null here) matches what was read, so the write is attempted and refused.
    expect(await saveLedger(guarded, { checkpointBlock: 1 } as never, null as never)).toBe("unavailable");
    expect((await createLedgerIfMissing(guarded)).status).toBe("unavailable");
    await expect(addHashEntry(guarded, "ledger:v1:referrals", "1:0", { player: "0x1" } as never)).rejects.toBeInstanceOf(PreviewReadOnlyError);
    expect(sent).toEqual([]);
  });
});

describe("payout and rewards code (from #138 and #139)", () => {
  beforeEach(() => setEnv("preview"));

  it("the campaign payout check refuses to record its result (so nothing is written to the Preview's store)", async () => {
    const paid = payout({ status: "paid", txHash: "0x" + "ab".repeat(32), paidAt: 5 });
    const sent: string[] = [];
    const raw = {
      hGetAll: vi.fn(async () => ({ [paid.id]: JSON.stringify(paid) })),
      hSet: vi.fn(async (..._a: unknown[]) => { sent.push("hSet"); return 1; }),
      hSetNX: vi.fn(async (..._a: unknown[]) => { sent.push("hSetNX"); return true; }),
    };
    const guarded = guardRedisClient(raw as object, false) as never;
    // No chain clients: the transaction is not found, so the check records that, and that write is refused.
    await expect(checkCampaignPayouts(guarded, [], Date.now() + 60_000)).rejects.toBeInstanceOf(PreviewReadOnlyError);
    expect(sent).toEqual([]);
  });

  it("the public rewards route only reads: it has no write call", () => {
    const src = read("app/api/profile/rewards/route.ts");
    expect(src).not.toMatch(/\.(set|setEx|hSet|hSetNX|hDel|del|incr|expire|zAdd|multi)\(/);
    expect(src).toMatch(/listCampaignPayouts/);
  });

  it("the ledger refresh (cron and page) takes its lock first, so a Preview never starts a payout check", () => {
    expect(read("app/api/ledger/refresh/route.ts")).toMatch(/acquireLedgerLock\(redis, 90\)/);
    expect(read("app/api/ledger/route.ts")).toMatch(/acquireLedgerLock\(redis, 60\)/);
  });
});

describe("the banner", () => {
  it("shows on every non-production build that cannot write, and never in production", () => {
    expect(showPreviewBanner({ APP_ENV: "preview", PREVIEW_WRITES: "" })).toBe(true);
    expect(showPreviewBanner({ APP_ENV: "development", PREVIEW_WRITES: "" })).toBe(true);
    expect(showPreviewBanner({ APP_ENV: "production", PREVIEW_WRITES: "" })).toBe(false);
    expect(showPreviewBanner({ APP_ENV: "preview", PREVIEW_WRITES: "1" })).toBe(false);
  });
});

describe("wiring", () => {
  it("every mutating route is wrapped", () => {
    const routes: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/^route\.tsx?$/.test(name)) routes.push(p);
      }
    };
    walk(join(ROOT, "app", "api"));
    const unwrapped: string[] = [];
    for (const p of routes) {
      const s = readFileSync(p, "utf8");
      for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
        if (new RegExp(`export async function ${m}\\(`).test(s)) unwrapped.push(`${p}:${m}`);
        if (new RegExp(`export async function ${m}\\(`).test(s) || new RegExp(`export const ${m} = previewWritesGuard\\(`).test(s)) {
          expect(s, p).toMatch(new RegExp(`export const ${m} = previewWritesGuard\\(${m}_impl\\)`));
        }
      }
    }
    expect(unwrapped).toEqual([]);
    expect(routes.length).toBeGreaterThan(20);
  });

  it("the shared client and the stats client both go through the guard", () => {
    expect(read("app/api/_lib/redis.ts")).toMatch(/guardRedisClient\(c\)/);
    expect(read("src/lib/stats/store.ts")).toMatch(/guardRedisClient\(c\)/);
  });

  it("the three cache saves skip only a Preview refusal, and rethrow anything else", () => {
    for (const f of ["app/api/bounties/route.ts", "app/api/prizes/route.ts", "src/lib/boundaryBlock.ts"]) {
      expect(read(f), f).toMatch(/if \(!isPreviewReadOnlyError\(e\)\) throw e;/);
    }
  });
});
