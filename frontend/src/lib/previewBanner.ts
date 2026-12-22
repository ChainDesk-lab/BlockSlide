/**
 * Whether to show the "Preview: read-only" banner. Client-safe: reads only the build-time values that
 * next.config.mjs inlines (NEXT_PUBLIC_APP_ENV from VERCEL_ENV; NEXT_PUBLIC_PREVIEW_REDIS_WRITES from
 * PREVIEW_REDIS_WRITES). Shown on every build that is not production and cannot write to Redis.
 */
export function showPreviewBanner(
  env: { APP_ENV?: string; PREVIEW_WRITES?: string } = {
    APP_ENV: process.env.NEXT_PUBLIC_APP_ENV,
    PREVIEW_WRITES: process.env.NEXT_PUBLIC_PREVIEW_REDIS_WRITES,
  },
): boolean {
  return env.APP_ENV !== "production" && env.PREVIEW_WRITES !== "1";
}
