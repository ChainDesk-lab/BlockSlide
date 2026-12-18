import { describe, expect, it, vi } from "vitest";
import { watchForUpdate, type UpdateRegistration } from "./swUpdate";

function fakeRegistration(opts: { waiting?: boolean } = {}) {
  const listeners: Record<string, Array<() => void>> = {};
  const postMessage = vi.fn();
  const installing = { state: "installing", listeners: [] as Array<() => void>, addEventListener(_t: "statechange", fn: () => void) { this.listeners.push(fn); } };
  const reg = {
    waiting: opts.waiting ? { postMessage } : null,
    installing: null as typeof installing | null,
    addEventListener(type: "updatefound", fn: () => void) { (listeners[type] ??= []).push(fn); },
  };
  const fire = (type: string) => (listeners[type] ?? []).forEach((fn) => fn());
  return { reg: reg as UpdateRegistration, raw: reg, installing, fire, postMessage };
}

describe("watchForUpdate", () => {
  it("announces a worker that is already waiting while the page is controlled", () => {
    const { reg, postMessage } = fakeRegistration({ waiting: true });
    const onReady = vi.fn();
    watchForUpdate(reg, true, onReady);
    expect(onReady).toHaveBeenCalledTimes(1);
    onReady.mock.calls[0][0]();
    expect(postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
  });

  it("does not announce on a first install (no controller yet)", () => {
    const { reg } = fakeRegistration({ waiting: true });
    const onReady = vi.fn();
    watchForUpdate(reg, false, onReady);
    expect(onReady).not.toHaveBeenCalled();
  });

  it("announces when a new worker finishes installing over a controlled page", () => {
    const f = fakeRegistration();
    const onReady = vi.fn();
    watchForUpdate(f.reg, true, onReady);
    f.raw.installing = f.installing as never;
    f.fire("updatefound");
    expect(onReady).not.toHaveBeenCalled();
    (f.installing as unknown as { state: string }).state = "installed";
    f.installing.listeners.forEach((fn) => fn());
    expect(onReady).toHaveBeenCalledTimes(1);
  });
});
