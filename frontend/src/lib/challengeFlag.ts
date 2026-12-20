/**
 * Challenge a friend is off unless a build sets NEXT_PUBLIC_CHALLENGES_ENABLED=true. When off, nothing
 * shows it (post-game card, board banner, ?challenge= links, profile card, /challenge pages) and the
 * challenge API routes answer 404. The flag is read at build time on both the client and the server.
 */
export function challengesEnabled(flag: string | undefined): boolean {
  return flag === "true";
}

export const CHALLENGES_ENABLED = challengesEnabled(process.env.NEXT_PUBLIC_CHALLENGES_ENABLED);

/** The 404 every challenge route returns while the feature is off. */
export function challengesOffResponse(): Response {
  return new Response(null, { status: 404 });
}
