// The journey map reads today's progress from the chain (dailyProgress) and says what counts.
// Wallet and RPC are mocked (e2e/support/celoMock.ts). Run against a dev or Preview build:
//   E2E_BASE_URL=http://localhost:3100 npx playwright test e2e/journey-map.spec.ts
import { expect, test, type Page } from "@playwright/test";
import { installCeloMock, PLAYER } from "./support/celoMock";

const SHOT = process.env.JOURNEY_SHOT ?? "journey-map.png";

async function setUpDevice(page: Page): Promise<void> {
  await page.context().addInitScript((player: string) => {
    localStorage.setItem("bs_device_seen_htp", "1");
    localStorage.setItem("flowstate_voting_reminder", JSON.stringify({ lastShownAt: 0, dismissedUntil: 9999999999999 }));
    localStorage.setItem(`bs_user_${player.toLowerCase()}_username_modal_dismissed`, "true");
    localStorage.setItem(`blockslide_telegram_${player.toLowerCase()}`, JSON.stringify({ joined: true }));
  }, PLAYER);
}

test("the journey map reads today's progress from the chain and states the counting rule", async ({ page, context }) => {
  test.setTimeout(180_000);
  const calls = await installCeloMock(context);
  await setUpDevice(page);
  const day = Math.floor(Date.now() / 1000 / 86_400);
  calls.daily = {
    day: BigInt(day), enabled: true, gamesToday: 4n, gamesPerReward: 7n, rewardsPaidToday: 1n, rewardsPerPlayer: 4n,
    rewardAmount: 25n * 10n ** 18n, minScore: 500n, budgetLeftToday: 2500n * 10n ** 18n, poolBalance: 20000n * 10n ** 18n,
    earnedToday: 1n, claimedToday: 0n,
  };

  await page.goto("/?tab=game", { waitUntil: "domcontentloaded" });
  const injected = page.getByRole("button", { name: "Injected" });
  await expect(async () => {
    if (!(await injected.isVisible().catch(() => false))) {
      const connect = page.getByRole("button", { name: /connect a wallet/i });
      if (await connect.isVisible().catch(() => false)) await connect.click({ timeout: 5_000 });
    }
    await expect(injected).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await injected.click();

  await page.getByRole("button", { name: "Your journey" }).first().click({ timeout: 60_000 });
  const modal = page.locator(".journey");
  await expect(modal).toBeVisible({ timeout: 30_000 });
  await expect(modal.getByText(/Counts saved games scoring 500\+ \(verified players\)\. Resets daily at .+ \(00:00 UTC\)\./)).toBeVisible();
  await expect(modal.getByText("4 of 7 games")).toBeVisible({ timeout: 30_000 });
  await expect(modal.getByText("Your totals (from Celo)")).toBeVisible();
  await expect(modal.getByText("Your bests on this device")).toHaveCount(0);
  await modal.screenshot({ path: SHOT });
});
