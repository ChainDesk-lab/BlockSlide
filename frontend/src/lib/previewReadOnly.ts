/**
 * Preview deployments may read production's Redis but must not write to it.
 *
 * Writes are allowed only when VERCEL_ENV is "production" (or, for a future separate Preview store,
 * when PREVIEW_REDIS_WRITES=1 is set). Anywhere else (Preview, local dev, unset) a write command is
 * refused before it is sent: it rejects with PreviewReadOnlyError("Preview: not saved"), so a caller
 * can never mistake a refused write for a saved one. Reads always pass through.
 *
 * Production is unchanged: the guard hands back the client itself, not a wrapper.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export const PREVIEW_NOT_SAVED = "Preview: not saved";

export class PreviewReadOnlyError extends Error {
  readonly command: string;
  constructor(command: string) {
    super(PREVIEW_NOT_SAVED);
    this.name = "PreviewReadOnlyError";
    this.command = command;
  }
}

export const isPreviewReadOnlyError = (e: unknown): e is PreviewReadOnlyError => e instanceof PreviewReadOnlyError;

/** Whether this deployment may write to Redis. Production always may; anything else only with PREVIEW_REDIS_WRITES=1. */
export function redisWritesAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return env.VERCEL_ENV === "production" || env.PREVIEW_REDIS_WRITES === "1";
}

/**
 * Every node-redis (v4) command that changes data, plus the ones the code base could reach for.
 * `multi` is handled separately (its `exec` is the write). Reads are not listed, so they pass through.
 */
export const REDIS_WRITE_COMMANDS: ReadonlySet<string> = new Set([
  "set", "setEx", "setNX", "pSetEx", "mSet", "mSetNX", "getSet", "append",
  "del", "unlink", "rename", "persist",
  "incr", "incrBy", "decr", "decrBy",
  "expire", "pExpire", "expireAt",
  "hSet", "hSetNX", "hmSet", "hDel", "hIncrBy", "hIncrByFloat",
  "lPush", "rPush", "lPop", "rPop", "lRem",
  "sAdd", "sRem", "zAdd", "zRem",
  "flushDb", "flushAll", "publish", "eval", "evalSha", "scriptLoad",
]);

const WRITE_EXECUTORS: ReadonlySet<string> = new Set(["exec", "execAsPipeline"]);

// Per-request record of refused writes, so a POST route can answer "Preview: not saved" even when its own
// catch block would otherwise hide the error. Outside a scope, refusals are still logged and thrown.
const scope = new AsyncLocalStorage<{ blocked: string[] }>();

function refuse(command: string): PreviewReadOnlyError {
  scope.getStore()?.blocked.push(command);
  console.warn(`[preview] not saved: redis ${command} refused (VERCEL_ENV=${process.env.VERCEL_ENV ?? "unset"})`);
  return new PreviewReadOnlyError(command);
}

/** Runs `fn` in a request scope and reports which writes it tried to make. Never throws by itself. */
export async function runPreviewScope<T>(fn: () => Promise<T>): Promise<{ value?: T; error?: unknown; blocked: string[] }> {
  const store = { blocked: [] as string[] };
  return scope.run(store, async () => {
    try {
      return { value: await fn(), blocked: store.blocked };
    } catch (error) {
      return { error, blocked: store.blocked };
    }
  });
}

/** A builder that accepts every queued command but refuses to run them. */
function refusedMulti(): unknown {
  const builder: Record<string | symbol, unknown> = new Proxy({} as Record<string | symbol, unknown>, {
    get(_t, prop) {
      if (typeof prop === "string" && WRITE_EXECUTORS.has(prop)) return () => Promise.reject(refuse("multi.exec"));
      if (prop === "then") return undefined; // not a thenable: `await builder` must not run the transaction
      return () => builder;
    },
  });
  return builder;
}

/**
 * Wraps a node-redis client. In a deployment that may write, returns `client` unchanged. Otherwise
 * returns a view where reads work and write commands reject with PreviewReadOnlyError (never sent).
 */
const guarded = new WeakMap<object, object>();

export function guardRedisClient<T extends object>(client: T, allowed: boolean = redisWritesAllowed()): T {
  if (allowed) return client;
  // One view per client, so callers see the same object each time.
  const existing = guarded.get(client);
  if (existing) return existing as T;
  const view = new Proxy(client, {
    get(target, prop) {
      if (typeof prop !== "string") return Reflect.get(target, prop, target);
      if (prop === "multi") return () => refusedMulti();
      if (REDIS_WRITE_COMMANDS.has(prop)) return (..._args: unknown[]) => Promise.reject(refuse(prop));
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  guarded.set(client, view);
  return view;
}
