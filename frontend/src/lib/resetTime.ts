/**
 * When the contract day resets: 00:00 UTC, shown in the player's own timezone, e.g. "1:00 AM GMT+1" in West
 * Africa, "7:00 PM EST" in New York. Formatted from `now`'s UTC date, so the local time is right across DST.
 */
export function resetTimeLabel(now: Date = new Date(), timeZone?: string, locale = "en-US"): string {
  const utcMidnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const local = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone }).format(utcMidnight);
  return `${local} (00:00 UTC)`;
}
