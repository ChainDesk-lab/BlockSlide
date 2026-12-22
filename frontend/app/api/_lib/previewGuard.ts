import { NextResponse } from "next/server";
import { PREVIEW_NOT_SAVED, redisWritesAllowed, runPreviewScope } from "../../../src/lib/previewReadOnly";

/**
 * Wraps a mutating route handler (POST, PUT, PATCH, DELETE). In production it runs the handler unchanged.
 * Elsewhere, if the request tried to write to Redis, the answer is 503 "Preview: not saved", whatever the
 * handler returned or caught: nothing was stored, so no success is reported.
 */
export function previewWritesGuard<A extends unknown[]>(handler: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    if (redisWritesAllowed()) return handler(...args);
    const run = await runPreviewScope(() => handler(...args));
    if (run.blocked.length > 0) {
      return NextResponse.json(
        { error: "preview_read_only", message: PREVIEW_NOT_SAVED },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (run.error !== undefined) throw run.error;
    return run.value as Response;
  };
}
