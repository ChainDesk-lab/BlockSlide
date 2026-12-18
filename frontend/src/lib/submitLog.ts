// Preview/dev-only submit log. Stage names and route names only: never an address or a seed.
// The build sets NEXT_PUBLIC_SUBMIT_DEBUG to "" in production (next.config.mjs), so logSubmit is a no-op there.

export type SubmitLogEntry = { t: number; source: "hook" | "app"; event: string };

const MAX = 60;
// Replaced (never mutated) on each log, so the reference is stable between changes: useSyncExternalStore
// re-renders forever if getSnapshot returns a new array on every call.
let snapshot: SubmitLogEntry[] = [];
const listeners = new Set<() => void>();

export function submitDebugEnabled(): boolean {
  return process.env.NEXT_PUBLIC_SUBMIT_DEBUG === "1";
}

export function logSubmit(source: SubmitLogEntry["source"], event: string): void {
  if (!submitDebugEnabled()) return;
  snapshot = [...snapshot, { t: Date.now(), source, event }].slice(-MAX);
  listeners.forEach((l) => l());
}

export function submitLogSnapshot(): SubmitLogEntry[] {
  return snapshot;
}

export function subscribeSubmitLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
