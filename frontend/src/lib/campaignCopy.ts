/** Shared wording for the campaign cards. Times are shown in West Africa Time (WAT). */

/** "Opens Wednesday 2:00 PM WAT", from the campaign's start instant. */
export function opensCopy(startsAt: string): string {
  const when = new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Lagos", weekday: "long", hour: "numeric", minute: "2-digit" }).format(new Date(startsAt));
  return `Opens ${when} WAT`;
}

/** "Ends Wed 6 Jan, 11:59 PM WAT". */
export function endsCopy(endsAt: string): string {
  const when = new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(endsAt));
  return `Ends ${when} WAT`;
}
