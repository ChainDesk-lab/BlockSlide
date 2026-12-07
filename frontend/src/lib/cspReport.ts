/**
 * Reading the reports browsers send for the report-only Content-Security-Policy
 * (securityHeaders.mjs, /api/csp-report). Both formats are accepted: the older
 * `application/csp-report` ({ "csp-report": {...} }) and the Reporting API's array of
 * { type, body }. Only what's needed to fix the policy is kept: the directive, what was blocked and
 * the page, with query strings and fragments removed, because a page URL can carry a sign-in
 * credential (Magic returns with ?magic_credential=…) and anyone can post here.
 */

export interface CspViolation { directive: string; blocked: string; page: string }

/** At most this many violations are read from one report. */
export const MAX_VIOLATIONS_PER_REPORT = 5;

const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** A URL without its query string or fragment; non-URL values ("inline", "eval") are kept as they are. */
export function withoutQuery(value: unknown): string {
  const s = text(value, 500);
  const cut = s.search(/[?#]/);
  return cut === -1 ? s : s.slice(0, cut);
}

export function cspViolations(report: unknown): CspViolation[] {
  const bodies: unknown[] = Array.isArray(report)
    ? report.filter((r) => r && typeof r === "object" && (r as { type?: unknown }).type === "csp-violation").map((r) => (r as { body?: unknown }).body)
    : report && typeof report === "object" && "csp-report" in report
      ? [(report as Record<string, unknown>)["csp-report"]]
      : [];
  return bodies
    .filter((b): b is Record<string, unknown> => !!b && typeof b === "object")
    .slice(0, MAX_VIOLATIONS_PER_REPORT)
    .map((b) => ({
      directive: text(b["effective-directive"] ?? b.effectiveDirective ?? b["violated-directive"], 60),
      blocked: withoutQuery(b["blocked-uri"] ?? b.blockedURL),
      page: withoutQuery(b["document-uri"] ?? b.documentURL),
    }));
}
