/**
 * The security headers on every response (securityHeaders.mjs, wired in next.config.mjs), the
 * report-only Content-Security-Policy, and the endpoint that receives its violation reports.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CSP_REPORT_PATH, CSP_SOURCES, contentSecurityPolicy, securityHeaders } from "../../securityHeaders.mjs";
import { MAX_VIOLATIONS_PER_REPORT, cspViolations, withoutQuery } from "./cspReport";
import nextConfig from "../../next.config.mjs";

const headers = () => Object.fromEntries(securityHeaders().map((h: { key: string; value: string }) => [h.key, h.value]));

/** The policy as { directive: sources[] }. */
function directives(policy: string): Record<string, string[]> {
  return Object.fromEntries(policy.split(";").map((d) => d.trim()).filter(Boolean).map((d) => {
    const [name, ...sources] = d.split(/\s+/);
    return [name, sources];
  }));
}

/** Whether a CSP source list allows `url` (exact origin, or a *.host wildcard one level deep). */
function allows(sources: string[], url: string): boolean {
  const u = new URL(url);
  return sources.some((s) => {
    if (s === "'self'" || s.startsWith("'")) return false;
    if (s === `${u.protocol}`) return true;
    const m = /^(https?:|wss?:)\/\/(\*\.)?([^/]+)$/.exec(s);
    if (!m || m[1] !== u.protocol) return false;
    return m[2] ? u.hostname.endsWith(`.${m[3]}`) && u.hostname.split(".").length === m[3].split(".").length + 1 : u.host === m[3];
  });
}

describe("security headers", () => {
  it("refuses framing, both ways: X-Frame-Options and an enforced frame-ancestors", () => {
    expect(headers()["X-Frame-Options"]).toBe("DENY");
    expect(headers()["Content-Security-Policy"]).toBe("frame-ancestors 'none'");
  });

  it("sets nosniff, the referrer policy, the permissions policy and HSTS", () => {
    const h = headers();
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["Strict-Transport-Security"]).toBe("max-age=63072000; includeSubDomains");
    const perms = h["Permissions-Policy"].split(",").map((p: string) => p.trim());
    for (const f of ["camera=()", "microphone=()", "geolocation=()", "payment=()", "usb=()"]) expect(perms).toContain(f);
  });

  it("does not restrict what the app uses: sharing, the clipboard and fullscreen stay allowed", () => {
    const perms = headers()["Permissions-Policy"];
    for (const f of ["web-share", "clipboard-write", "clipboard-read", "fullscreen"]) expect(perms).not.toContain(f);
  });

  it("the full policy is report-only: it is never sent as an enforcing header", () => {
    const h = headers();
    expect(h["Content-Security-Policy-Report-Only"]).toBe(contentSecurityPolicy());
    expect(h["Content-Security-Policy"]).not.toContain("connect-src");
    expect(h["Content-Security-Policy"]).not.toContain("script-src");
  });

  it("next.config sends them on every route, alongside the existing cache and COOP rules", async () => {
    const rules = await (nextConfig as { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> }).headers();
    // Next applies every rule whose source matches, so a second "/:path*" rule adds to the first.
    const all = rules.filter((r) => r.source === "/:path*");
    expect(all.some((r) => JSON.stringify(r.headers) === JSON.stringify(securityHeaders()))).toBe(true);
    // No other rule sets any of these keys (a later rule would override them).
    const keys = new Set(securityHeaders().map((h: { key: string }) => h.key));
    const setters = rules.flatMap((r) => r.headers.filter((h) => keys.has(h.key)).map(() => r));
    expect(new Set(setters).size).toBe(1);
    // The rules that were already there are kept.
    expect(rules.length).toBeGreaterThan(1);
    expect(JSON.stringify(rules)).toContain("Cross-Origin-Opener-Policy");
  });
});

describe("the report-only Content-Security-Policy", () => {
  const d = directives(contentSecurityPolicy());

  it("has the expected shape, and reports to our endpoint", () => {
    expect(d["default-src"]).toEqual(["'self'"]);
    expect(d["object-src"]).toEqual(["'none'"]);
    expect(d["base-uri"]).toEqual(["'self'"]);
    expect(d["form-action"]).toEqual(["'self'"]);
    expect(d["frame-ancestors"]).toEqual(["'none'"]);
    expect(d["report-uri"]).toEqual([CSP_REPORT_PATH]);
    expect(CSP_REPORT_PATH).toBe("/api/csp-report");
  });

  it("never allows eval, and allows no script host beyond our own and Vercel's toolbar", () => {
    expect(contentSecurityPolicy()).not.toContain("unsafe-eval");
    expect(d["script-src"]).toEqual(["'self'", "'unsafe-inline'", "https://vercel.live"]);
  });

  it("has no wildcard that would allow any host for code or data", () => {
    for (const k of ["script-src", "connect-src", "frame-src", "style-src", "font-src", "default-src"]) {
      for (const s of d[k]) {
        expect(s, `${k} ${s}`).not.toBe("*");
        expect(s, `${k} ${s}`).not.toMatch(/^(https?|wss?):$/);
        expect(s, `${k} ${s}`).not.toMatch(/^(https?|wss?):\/\/\*$/);
        expect(s, `${k} ${s}`).not.toMatch(/^(https?|wss?):\/\/\*\.[^.]+$/); // e.g. https://*.com
      }
    }
  });

  it.each([
    // Magic (email sign-in)
    ["frame-src", "https://auth.magic.link/send"],
    ["connect-src", "https://api.magic.link/v1/auth"],
    ["connect-src", "https://rpc.magic.link/celo"],
    // WalletConnect / Reown
    ["connect-src", "wss://relay.walletconnect.org/?projectId=x"],
    ["connect-src", "wss://relay.walletconnect.com"],
    ["connect-src", "https://rpc.walletconnect.org/v1"],
    ["connect-src", "https://pulse.walletconnect.org/e"],
    ["connect-src", "https://api.web3modal.org/getWallets"],
    ["frame-src", "https://verify.walletconnect.org/abc"],
    ["frame-src", "https://verify.walletconnect.com/abc"],
    // MetaMask SDK
    ["connect-src", "https://mm-sdk-analytics.api.cx.metamask.io/evt"],
    ["connect-src", "wss://metamask-sdk.api.cx.metamask.io"],
    // Celo RPCs
    ["connect-src", "https://forno.celo.org"],
    ["connect-src", "https://rpc.ankr.com/celo"],
    // Goldsky subgraph
    ["connect-src", "https://api.goldsky.com/api/public/project_x/subgraphs/blockslide-leaderboard/2.0.0/gn"],
    // Blockscout
    ["connect-src", "https://celo.blockscout.com/api/v2/addresses/0x1"],
    // GoodDollar identity / claim
    ["connect-src", "https://goodserver.gooddollar.org/verify"],
    // Google Fonts
    ["style-src", "https://fonts.googleapis.com/css2?family=Inter"],
    ["font-src", "https://fonts.gstatic.com/s/inter/v1.woff2"],
    // Vercel (preview toolbar)
    ["script-src", "https://vercel.live/_next-live/feedback/feedback.js"],
    ["frame-src", "https://vercel.live/_next-live/feedback"],
    ["connect-src", "https://vercel.live/api"],
  ])("%s allows %s", (directive, url) => {
    expect(allows(d[directive], url), `${directive} should allow ${url}: ${d[directive].join(" ")}`).toBe(true);
  });

  it.each([
    ["connect-src", "https://evil.example"],
    ["connect-src", "https://magic.link.evil.example"],
    ["frame-src", "https://evil.magic.link.example"],
    ["frame-src", "https://api.magic.link"], // Magic's iframe is only auth.magic.link
    ["script-src", "https://auth.magic.link/sdk.js"], // scripts come only from our own origin
  ])("%s does not allow %s", (directive, url) => {
    expect(allows(d[directive], url)).toBe(false);
  });

  it("every listed source is HTTPS or WSS", () => {
    for (const group of Object.values(CSP_SOURCES)) {
      for (const list of Object.values(group as Record<string, string[]>)) {
        for (const s of list) expect(s).toMatch(/^(https|wss):\/\//);
      }
    }
  });

  it("covers every external origin named in the app's source, or it is a link or server-only", () => {
    // Links the player follows (navigation isn't governed by connect/frame-src) and calls made only
    // from the server. A new origin anywhere in src/ or app/ must go in the policy or in this list.
    const notFetchedByTheBrowser = new Set([
      "https://blockslide.app",      // our own site: links and metadata
      "https://celoscan.io",         // transaction links
      "https://t.me",                // Telegram links
      "https://x.com",               // X link
      "https://flowstate.network",   // voting link
      "https://wallet.gooddollar.org", // GoodDollar wallet link
      "https://metamask.app.link",   // MetaMask deep link (a page navigation)
      "https://cloud.reown.com",     // named in a console message
      "https://api.telegram.org",    // server only (src/lib/notify.ts)
      "https://api.etherscan.io",    // server only (src/lib/txcount/etherscan.ts, read by /api/txcount)
    ]);
    const root = join(__dirname, "../..");
    const files = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !e.name.endsWith(".test.ts") ? [join(dir, e.name)] : []);
    const origins = new Set<string>();
    for (const f of [...files("src"), ...files("app")]) {
      for (const m of readFileSync(join(root, f), "utf8").matchAll(/https:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) origins.add(`https://${m[1].toLowerCase()}`);
    }
    expect(origins.size).toBeGreaterThan(5); // the scan found the source
    for (const o of origins) {
      if (notFetchedByTheBrowser.has(o)) continue;
      const ok = ["connect-src", "style-src", "font-src", "frame-src", "script-src"].some((k) => allows(d[k], `${o}/`));
      expect(ok, `${o} is not in the CSP`).toBe(true);
    }
  });
});

describe("CSP violation reports", () => {
  it("withoutQuery drops query strings and fragments (a Magic return URL carries a credential)", () => {
    expect(withoutQuery("https://blockslide.app/?magic_credential=SECRET")).toBe("https://blockslide.app/");
    expect(withoutQuery("https://blockslide.app/play#token=SECRET")).toBe("https://blockslide.app/play");
    expect(withoutQuery("inline")).toBe("inline");
    expect(withoutQuery(42)).toBe("");
    expect(withoutQuery("x".repeat(1000))).toHaveLength(500);
  });

  it("reads the older report format", () => {
    expect(cspViolations({
      "csp-report": {
        "document-uri": "https://blockslide.app/?magic_credential=SECRET",
        "effective-directive": "connect-src",
        "blocked-uri": "https://new-host.example/rpc?key=abc",
      },
    })).toEqual([{ directive: "connect-src", blocked: "https://new-host.example/rpc", page: "https://blockslide.app/" }]);
  });

  it("reads the Reporting API format, keeping only CSP violations", () => {
    expect(cspViolations([
      { type: "csp-violation", body: { documentURL: "https://blockslide.app/shop", effectiveDirective: "frame-src", blockedURL: "https://x.example/f?a=1" } },
      { type: "deprecation", body: { id: "x" } },
    ])).toEqual([{ directive: "frame-src", blocked: "https://x.example/f", page: "https://blockslide.app/shop" }]);
  });

  it("ignores junk and caps how much one report can log", () => {
    for (const junk of [null, 1, "x", {}, [], [{ type: "csp-violation" }], { "csp-report": "nope" }]) expect(cspViolations(junk)).toEqual([]);
    const many = Array.from({ length: 50 }, () => ({ type: "csp-violation", body: { effectiveDirective: "img-src" } }));
    expect(cspViolations(many)).toHaveLength(MAX_VIOLATIONS_PER_REPORT);
  });
});

describe("POST /api/csp-report", () => {
  afterEach(() => vi.restoreAllMocks());

  const post = async (body: string) => {
    const { POST } = await import("../../app/api/csp-report/route");
    const { NextRequest } = await import("next/server");
    return POST(new NextRequest("https://blockslide.app/api/csp-report", { method: "POST", body, headers: { "content-type": "application/csp-report" } }));
  };

  it("logs each violation on one line, without query strings, and answers 204", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await post(JSON.stringify({ "csp-report": { "document-uri": "https://blockslide.app/?magic_credential=SECRET", "effective-directive": "connect-src", "blocked-uri": "https://h.example/x" } }));
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe("[csp-report]");
    expect(String(warn.mock.calls[0][1])).not.toContain("SECRET");
  });

  it("answers 204 to anything else without logging", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const body of ["", "not json", "{}", "x".repeat(100_000)]) expect((await post(body)).status).toBe(204);
    expect(warn).not.toHaveBeenCalled();
  });
});
