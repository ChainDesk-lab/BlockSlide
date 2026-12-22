import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { CHALLENGES_ENABLED, challengesEnabled, challengesOffResponse } from "./challengeFlag";
import { GET as getChallenge } from "../../app/api/challenges/[id]/route";

const FRONTEND = join(__dirname, "..", "..");
const GUARD = "if (!CHALLENGES_ENABLED) return challengesOffResponse();";

describe("challengesEnabled", () => {
  it("is off unless the flag is exactly 'true'", () => {
    expect(challengesEnabled(undefined)).toBe(false);
    expect(challengesEnabled("")).toBe(false);
    expect(challengesEnabled("false")).toBe(false);
    expect(challengesEnabled("1")).toBe(false);
    expect(challengesEnabled("TRUE")).toBe(false);
    expect(challengesEnabled("true")).toBe(true);
  });

  it("the off response is a bare 404", async () => {
    const res = challengesOffResponse();
    expect(res.status).toBe(404);
  });

  it("a real challenge route answers 404 while the flag is off (test env has it unset)", async () => {
    expect(CHALLENGES_ENABLED).toBe(false);
    const req = new NextRequest("http://localhost/api/challenges/abc");
    const res = await getChallenge(req, { params: { id: "abc" } });
    expect(res.status).toBe(404);
  });
});

describe("challenge entry points are gated", () => {
  const routes = [
    "app/api/challenges/route.ts",
    "app/api/challenges/scan/route.ts",
    "app/api/challenges/[id]/route.ts",
    "app/api/challenges/[id]/result/route.ts",
    "app/api/challenges/[id]/accept/route.ts",
  ];

  for (const file of routes) {
    it(`${file} returns 404 before any work`, () => {
      const src = readFileSync(join(FRONTEND, file), "utf8");
      // every exported handler starts with the guard
      // (a mutating handler is the body of POST_impl, wrapped by previewWritesGuard)
      const handlers = [...src.matchAll(/(?:export )?async function (GET|POST)(?:_impl)?\([^)]*\)[^{]*\{\n([^\n]*)/g)];
      expect(handlers.length).toBeGreaterThan(0);
      for (const [, name, firstLine] of handlers) {
        expect(firstLine.trim(), `${file} ${name}`).toBe(GUARD);
      }
    });
  }

  it("challenge page 404s while off", () => {
    const src = readFileSync(join(FRONTEND, "app/challenge/[id]/page.tsx"), "utf8");
    expect(src).toContain("if (!CHALLENGES_ENABLED) notFound();");
  });

  it("profile card is hidden while off", () => {
    const src = readFileSync(join(FRONTEND, "app/profile/[identifier]/ProfileView.tsx"), "utf8");
    expect(src).toContain("{CHALLENGES_ENABLED && <ChallengesCard");
  });

  it("App gates the URL param, banner and share cards", () => {
    const src = readFileSync(join(FRONTEND, "src/App.tsx"), "utf8");
    expect(src).toContain("CHALLENGES_ENABLED && challengeParam");
    expect(src).toContain("CHALLENGES_ENABLED ? readActiveChallenge(address) : null");
    expect(src).toContain("CHALLENGES_ENABLED && challenge && challengeClosed");
    expect(src.match(/CHALLENGES_ENABLED && phase === "done" && lastSubmit && <ChallengeShareCard/g)?.length).toBe(2);
  });
});
