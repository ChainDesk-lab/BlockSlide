/**
 * Test-only session age override (?sessionAgeMin=106 on Preview and dev).
 * Off in production: the flag is computed at build time, so the production bundle compiles it to "".
 * Vercel production builds set VERCEL_ENV=production; a local build without VERCEL_ENV uses NODE_ENV.
 */
export function overrideAllowed(env) {
  const isProd = env.VERCEL_ENV ? env.VERCEL_ENV === "production" : env.NODE_ENV === "production";
  return isProd ? "" : "1";
}
