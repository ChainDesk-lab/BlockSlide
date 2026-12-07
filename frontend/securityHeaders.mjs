/**
 * Security headers for every response (next.config.mjs). Plain JS so next.config can import it;
 * src/lib/securityHeaders.test.ts checks it.
 *
 * Enforced now: no framing (X-Frame-Options and CSP frame-ancestors), no MIME sniffing, a referrer
 * policy that still sends our origin cross-site (Magic and WalletConnect read it), no camera,
 * microphone, location, payment or USB access, and HTTPS-only (HSTS).
 *
 * The full Content-Security-Policy is REPORT-ONLY for now: browsers log and report what it would
 * block (to /api/csp-report) but block nothing, so a missed domain can't break sign-in, wallets
 * or the game. Once the reports are clean it can be switched to enforcing. Every external domain
 * the browser talks to is listed by purpose; server-only endpoints (Telegram, CELO_RPC_URLS,
 * Redis) don't belong here.
 */

/** Where each part of the app reaches, by directive. Wildcards cover one subdomain level. */
export const CSP_SOURCES = {
  // Magic (email sign-in): its iframe on auth.magic.link and its API.
  magic: { connect: ["https://*.magic.link"], frame: ["https://auth.magic.link"] },
  // WalletConnect / Reown: relay, RPC, verify iframe, analytics and the wallet list.
  walletConnect: {
    connect: [
      "https://*.walletconnect.org", "https://*.walletconnect.com", "wss://*.walletconnect.org", "wss://*.walletconnect.com",
      "https://api.web3modal.org", "https://api.web3modal.com",
    ],
    frame: [
      "https://verify.walletconnect.org", "https://verify.walletconnect.com",
      "https://secure.walletconnect.org", "https://secure-mobile.walletconnect.org", "https://secure-mobile.walletconnect.com",
    ],
  },
  // MetaMask SDK (mobile deep link): its relay and analytics.
  metaMask: { connect: ["https://*.api.cx.metamask.io", "wss://*.api.cx.metamask.io"] },
  // Celo RPCs the browser reads from (wagmi, the game, Magic's network config).
  rpc: { connect: ["https://forno.celo.org", "https://rpc.ankr.com"] },
  // The leaderboard subgraph (NEXT_PUBLIC_SUBGRAPH_URL).
  goldsky: { connect: ["https://api.goldsky.com"] },
  // Celo block explorer API.
  blockscout: { connect: ["https://celo.blockscout.com"] },
  // GoodDollar identity and claim services.
  goodDollar: { connect: ["https://*.gooddollar.org"] },
  // Google Fonts: the stylesheet and the font files.
  googleFonts: { style: ["https://fonts.googleapis.com"], font: ["https://fonts.gstatic.com"] },
  // Vercel's toolbar on preview deployments.
  vercel: {
    script: ["https://vercel.live"], style: ["https://vercel.live"], frame: ["https://vercel.live"],
    connect: ["https://vercel.live", "wss://ws-us3.pusher.com"], font: ["https://vercel.live", "https://assets.vercel.com"],
  },
};

export const CSP_REPORT_PATH = "/api/csp-report";

/** @param {"connect" | "frame" | "script" | "style" | "font"} kind */
const from = (kind) => Object.values(CSP_SOURCES).flatMap((s) => /** @type {Record<string, string[]>} */ (s)[kind] ?? []);

/** The Content-Security-Policy, as one header value. */
export function contentSecurityPolicy() {
  const directives = {
    "default-src": ["'self'"],
    // 'unsafe-inline': Next's app router and the theme/service-worker snippets in app/layout.tsx are
    // inline scripts. A nonce from middleware would let this go; until then the policy can't stop
    // inline script injection, but it does pin where code and data can come from.
    "script-src": ["'self'", "'unsafe-inline'", ...from("script")],
    "style-src": ["'self'", "'unsafe-inline'", ...from("style")],
    "font-src": ["'self'", "data:", ...from("font")],
    "img-src": ["'self'", "data:", "blob:", "https:"],
    "connect-src": ["'self'", ...from("connect")],
    "frame-src": ["'self'", ...from("frame")],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
    "report-uri": [CSP_REPORT_PATH],
  };
  return Object.entries(directives).map(([k, v]) => `${k} ${[...new Set(v)].join(" ")}`).join("; ");
}

/** Headers for every route. */
export function securityHeaders() {
  return [
    { key: "X-Frame-Options", value: "DENY" },
    // Enforced on its own so framing is refused now, while the full policy below only reports.
    { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
    { key: "Content-Security-Policy-Report-Only", value: contentSecurityPolicy() },
    { key: "X-Content-Type-Options", value: "nosniff" },
    // Sends only our origin to other sites, never paths or query strings (which can carry Magic's
    // sign-in credential); same-site requests keep the full URL.
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // GoodDollar's face check runs on GoodDollar's own site (a full-page redirect), so our pages
    // never need the camera.
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
    // Two years. .app is on the browsers' HSTS preload list already, so this only restates it.
    { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  ];
}
