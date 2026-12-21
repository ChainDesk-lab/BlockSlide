/**
 * The feedback reminder's place in the popup queue: it waits for the game-over sheet and the journey map to
 * close, and for the Christmas popup, so only one popup shows at a time.
 */
export function feedbackPopupDue(i: { feedbackDue: boolean; christmasShowing: boolean; sheetOpen: boolean; journeyOpen: boolean }): boolean {
  return i.feedbackDue && !i.christmasShowing && !i.sheetOpen && !i.journeyOpen;
}

/** The WAT calendar day (YYYY-MM-DD). The reminder shows once per WAT day. */
export function watDayKey(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
