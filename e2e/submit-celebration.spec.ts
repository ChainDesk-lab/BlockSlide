// A confirmed save must end on the celebration: Pip's celebrate class and the celebration copy.
// The wallet and Celo RPC are mocked (e2e/support/celoMock.ts), so the submit is a real app path with a fake chain.
// Run against a running dev or Preview build: E2E_BASE_URL=http://localhost:3100 npx playwright test e2e/submit-celebration.spec.ts
import { expect, test, type Page } from "@playwright/test";
import { installCeloMock, PLAYER } from "./support/celoMock";

const KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const;

async function setUp(page: Page): Promise<void> {
  // Skip first-visit prompts so they don't sit over the game.
  await page.context().addInitScript((player: string) => {
    localStorage.setItem("bs_device_seen_htp", "1");
    localStorage.setItem("flowstate_voting_reminder", JSON.stringify({ lastShownAt: 0, dismissedUntil: 9999999999999 }));
    localStorage.setItem(`bs_user_${player.toLowerCase()}_username_modal_dismissed`, "true");
  }, PLAYER);
  await page.goto("/?tab=game&submitDebug=1", { waitUntil: "domcontentloaded" });
  // The connect button can be clicked before hydration finishes, so retry until the wallet list opens.
  const injected = page.getByRole("button", { name: "Injected" });
  const connect = page.getByRole("button", { name: /connect a wallet/i });
  await expect(async () => {
    if (!(await injected.isVisible().catch(() => false))) await connect.click({ timeout: 5_000 });
    await expect(injected).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await injected.click();
  await page.getByRole("button", { name: /new game/i }).first().click({ timeout: 30_000 });
}

/** Plays until the game-over sheet opens. */
async function playToGameOver(page: Page): Promise<void> {
  const sheet = page.locator(".gos");
  for (let round = 0; round < 400 && !(await sheet.isVisible().catch(() => false)); round++) {
    for (let j = 0; j < 10; j++) await page.keyboard.press(KEYS[(round * 7 + j * 3 + (j % 2)) % 4]);
  }
  await expect(sheet).toBeVisible({ timeout: 60_000 });
}

async function expectCelebrated(page: Page): Promise<void> {
  const celebration = page.getByTestId("celebration");
  await expect(celebration).toBeVisible({ timeout: 20_000 });
  await expect(celebration.getByTestId("celebration-line")).not.toHaveText("");
  const pip = page.locator(".gos .pip").first();
  await expect(pip).toHaveClass(/pip--(best|better|lower|reward)/);
  const animation = await pip.evaluate((el) => getComputedStyle(el).animationName);
  expect(animation).not.toBe("none");
  await expect(page.locator(".gos").getByRole("button", { name: /^submit/i })).toHaveCount(0);
}

test("a confirmed submit ends on the celebration with Pip animating", async ({ page, context }) => {
  test.setTimeout(240_000);
  const calls = await installCeloMock(context);
  await setUp(page);
  await playToGameOver(page);

  await page.locator(".gos").getByRole("button", { name: /submit/i }).first().click();
  await expectCelebrated(page);

  expect(calls.sent.filter((c) => c.fn === "submitScore")).toHaveLength(1);
});

test("an unconfirmed save shows Check again, then celebrates once the chain confirms it", async ({ page, context }) => {
  test.setTimeout(300_000);
  const calls = await installCeloMock(context);
  await setUp(page);
  await playToGameOver(page);

  calls.holdReceipts = true;
  await page.locator(".gos").getByRole("button", { name: /submit/i }).first().click();
  // The capped wait is 60 s; after it the app must say it is still confirming, not stay on Saving.
  await expect(page.locator(".gos")).toContainText("Still confirming on Celo", { timeout: 120_000 });

  calls.holdReceipts = false;
  await page.locator(".gos").getByRole("button", { name: /check again/i }).click();
  await expectCelebrated(page);
  expect(calls.sent.filter((c) => c.fn === "submitScore")).toHaveLength(1);
});
