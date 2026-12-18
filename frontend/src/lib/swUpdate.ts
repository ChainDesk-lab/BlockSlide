/**
 * Tells the page when a new service-worker version is waiting, and applies it on request.
 * The worker only activates when the player taps Reload (see public/sw.js), so an open game is never
 * interrupted.
 */

export type UpdateRegistration = {
  waiting: { postMessage(msg: unknown): void } | null;
  installing: EventTargetLike | null;
  addEventListener(type: "updatefound", listener: () => void): void;
};

type EventTargetLike = {
  state: string;
  addEventListener(type: "statechange", listener: () => void): void;
};

/**
 * Calls onReady(apply) once a new version is waiting while this page is already controlled. On a first
 * install there is nothing to update, so nothing is announced.
 */
export function watchForUpdate(
  reg: UpdateRegistration,
  hasController: boolean,
  onReady: (apply: () => void) => void,
): void {
  const apply = () => reg.waiting?.postMessage({ type: "SKIP_WAITING" });
  if (reg.waiting && hasController) onReady(apply);
  reg.addEventListener("updatefound", () => {
    const worker = reg.installing;
    if (!worker) return;
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed" && hasController) onReady(apply);
    });
  });
}
