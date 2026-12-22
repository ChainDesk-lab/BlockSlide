/**
 * Rewards from BlockSlide on the profile: which paid payouts a wallet sees, their order and total, the
 * transaction link, and the guarantee that these never reach game earnings, XP, streak or leaderboard.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { CampaignPayout } from "./campaignPayouts";
import { celoscanTx, isWalletAddress, profileRewards } from "./profileRewards";

const ME = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const TX = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

function payout(over: Partial<CampaignPayout> & Pick<CampaignPayout, "id" | "kind">): CampaignPayout {
  return { payTo: ME, amountG: 100, status: "paid", createdAt: 1_000, paidAt: 2_000, txHash: TX(1), ...over };
}

describe("profileRewards", () => {
  it("lists only paid payouts to this wallet, newest first, with the total", () => {
    const payouts: CampaignPayout[] = [
      payout({ id: "feedback:a", kind: "feedback", amountG: 200, paidAt: 5_000, txHash: TX(5) }),
      payout({ id: "xcampaign:b", kind: "xcampaign", amountG: 100, paidAt: 9_000, txHash: TX(9) }),
      payout({ id: "campus:c", kind: "campus", amountG: 50, paidAt: 7_000, txHash: TX(7) }),
      payout({ id: "feedback:pending", kind: "feedback", amountG: 999, status: "pending", paidAt: undefined, txHash: undefined }),
      payout({ id: "feedback:other", kind: "feedback", amountG: 777, payTo: OTHER, paidAt: 8_000, txHash: TX(8) }),
    ];
    const r = profileRewards(payouts, ME);
    expect(r.items.map((i) => i.id)).toEqual(["xcampaign:b", "campus:c", "feedback:a"]);
    expect(r.totalG).toBe(350);
  });

  it("gives each kind its label, and the amount, time and transaction", () => {
    const [row] = profileRewards([payout({ id: "campus:c", kind: "campus", amountG: 281000, paidAt: 42, txHash: TX(3) })], ME).items;
    expect(row).toEqual({ id: "campus:c", kind: "campus", label: "Campus ambassador", amountG: 281000, paidAt: 42, txHash: TX(3) });
    expect(profileRewards([payout({ id: "feedback:x", kind: "feedback" })], ME).items[0].label).toBe("Feedback bounty");
    expect(profileRewards([payout({ id: "xcampaign:x", kind: "xcampaign" })], ME).items[0].label).toBe("X campaign");
  });

  it("matches the wallet regardless of letter case", () => {
    const r = profileRewards([payout({ id: "feedback:a", kind: "feedback", payTo: ME.toLowerCase() })], ME.toUpperCase().replace("0X", "0x"));
    expect(r.items).toHaveLength(1);
  });

  it("is empty (so the section is hidden) when the wallet has nothing paid", () => {
    expect(profileRewards([], ME)).toEqual({ items: [], totalG: 0 });
    expect(profileRewards([payout({ id: "feedback:p", kind: "feedback", status: "pending", txHash: undefined, paidAt: undefined })], ME).items).toEqual([]);
  });

  it("leaves out a paid payout that has no transaction to link to", () => {
    expect(profileRewards([payout({ id: "feedback:n", kind: "feedback", txHash: undefined })], ME).items).toEqual([]);
  });

  it("falls back to the creation time when a paid record has no paidAt", () => {
    const [row] = profileRewards([payout({ id: "feedback:f", kind: "feedback", paidAt: undefined, createdAt: 123 })], ME).items;
    expect(row.paidAt).toBe(123);
  });
});

describe("helpers", () => {
  it("links a transaction on Celoscan", () => {
    expect(celoscanTx(TX(255))).toBe(`https://celoscan.io/tx/${TX(255)}`);
  });

  it("accepts only 0x-prefixed 40-hex wallet addresses", () => {
    expect(isWalletAddress(ME)).toBe(true);
    expect(isWalletAddress(ME.slice(0, 41))).toBe(false);
    expect(isWalletAddress("not-a-wallet")).toBe(false);
    expect(isWalletAddress("")).toBe(false);
  });
});

describe("wiring", () => {
  const read = (p: string) => readFileSync(join(__dirname, "..", "..", p), "utf8");

  it("shows the section on the profile page, and the stylesheet is loaded", () => {
    expect(read("app/profile/[identifier]/ProfileView.tsx")).toContain("<ProfileRewards address={profileAddress} />");
    expect(read("app/layout.tsx")).toContain('import "../src/styles/profile-rewards.css";');
  });

  it("is read-only: the API route never writes to Redis", () => {
    const route = read("app/api/profile/rewards/route.ts");
    expect(route).toContain("listCampaignPayouts");
    expect(route).not.toMatch(/saveCampaignPayout|addCampaignPayout|\.hSet|\.set\(|\.del\(/);
  });

  it("is kept out of game earnings, XP, streak and the leaderboard", () => {
    const dirs = ["lib/ledger", "lib/season5", "lib/stats"].map((d) => join(__dirname, d));
    const offenders: string[] = [];
    for (const dir of dirs) {
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir)) {
        if (!f.endsWith(".ts") || f.endsWith(".test.ts")) continue;
        if (readFileSync(join(dir, f), "utf8").includes("profileRewards")) offenders.push(f);
      }
    }
    expect(offenders).toEqual([]);
    expect(read("src/components/ProfileRewards.tsx")).not.toMatch(/\bxp\b|streak|leaderboard/i);
  });
});
