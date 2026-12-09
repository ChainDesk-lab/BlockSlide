#!/usr/bin/env node
// `npm test` compiles the tests against matchstick-as, a dev dependency. npm skips dev dependencies when
// NODE_ENV=production (or with --omit=dev), and asc then fails with "matchstick-as/assembly/index.ts not found".
import { createRequire } from "node:module";
try {
  createRequire(import.meta.url).resolve("matchstick-as/assembly/index.ts");
} catch {
  console.error("matchstick-as is not installed, so the tests can't compile.\n" +
    "Install the dev dependencies: npm ci --include=dev\n" +
    `(npm leaves them out when NODE_ENV=production${process.env.NODE_ENV === "production" ? ", which is set in this shell" : ""}, or with --omit=dev.)`);
  process.exit(1);
}
