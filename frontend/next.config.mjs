import { securityHeaders } from "./securityHeaders.mjs";
import { overrideAllowed } from "./testOverride.mjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Build version, sent with client error reports so a failure can be matched to a deploy.
  env: {
    NEXT_PUBLIC_APP_VERSION: (process.env.VERCEL_GIT_COMMIT_SHA || "dev").slice(0, 7),
    // Submit debug log: on for Preview and dev, off only when VERCEL_ENV is production (Preview builds use NODE_ENV=production too).
    NEXT_PUBLIC_SUBMIT_DEBUG: process.env.VERCEL_ENV === "production" ? "" : "1",
    // Read-only banner: the build's environment, and whether this deployment may write to Redis (src/lib/previewBanner.ts).
    NEXT_PUBLIC_APP_ENV: process.env.VERCEL_ENV || "development",
    NEXT_PUBLIC_PREVIEW_REDIS_WRITES: process.env.PREVIEW_REDIS_WRITES === "1" ? "1" : "",
    // Feedback form preview (?previewFeedback=1): open to any visitor on non-production builds, admin-only in production.
    NEXT_PUBLIC_FEEDBACK_PREVIEW_OPEN: process.env.VERCEL_ENV === "production" ? "" : "1",
    // XP to G$ conversion card on the profile: off unless set to "true" for the build (src/lib/xpConversion.ts).
    NEXT_PUBLIC_XP_CONVERSION: process.env.NEXT_PUBLIC_XP_CONVERSION === "true" ? "true" : "",
    // Test-only ?sessionAgeMin= override: "1" on Preview and dev, "" in production.
    NEXT_PUBLIC_SESSION_TEST_OVERRIDE: overrideAllowed({ VERCEL_ENV: process.env.VERCEL_ENV, NODE_ENV: process.env.NODE_ENV }),
  },
  // No ESLint config ships with this project; don't fail the build on it.
  eslint: { ignoreDuringBuilds: true },
  // Allow popups for auth flows that need them. `same-origin-allow-popups`
  // permits authentication popups while keeping opener↔popup links intact.
  // We deliberately do NOT set Cross-Origin-Embedder-Policy: enabling COEP would
  // require CORP headers on every cross-origin asset and break image/RPC loads.
  async headers() {
    return [
      // Service worker: NEVER cache. Browsers must check for updates on every load.
      // Critical: old SW won't uninstall without browsers fetching the new version.
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
      // Static assets: cache indefinitely (Next.js adds content hash to filenames)
      {
        source: "/_next/static/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
        ],
      },
      // Dynamic content: revalidate on each request to prevent stale builds
      {
        source: "/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
        ],
      },
      // Security headers on every response (see securityHeaders.mjs). The CSP itself is report-only.
      { source: "/:path*", headers: securityHeaders() },
    ];
  },
  webpack: (config) => {
    // Optional transitive deps of WalletConnect/wagmi that aren't needed in the
    // browser bundle — mark external to silence "module not found" warnings.
    config.externals.push("pino-pretty", "lokijs", "encoding");
    // Optional Privy integrations (fiat onramp, Farcaster/Solana mini-apps) that
    // are lazily loaded and not installed. Vite auto-externalized these; webpack
    // is stricter, so resolve them to empty modules to match that behavior.
    config.resolve.alias = {
      ...config.resolve.alias,
      "@stripe/crypto": false,
      "@farcaster/mini-app-solana": false,
      // React-Native-only storage referenced by @metamask/sdk; unused in browser.
      "@react-native-async-storage/async-storage": false,
    };
    return config;
  },
};

export default nextConfig;
