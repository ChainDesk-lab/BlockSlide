import { test, expect, type Page } from "@playwright/test";

// The unsaved-game guard, the streak-badge prompt and the profile streak card, on the feel-preview fixtures
// (dev server with NEXT_PUBLIC_GAME_FEEL_V2=1). No wallet: the fixtures render the states directly.
const go = (page: Page, state: string) => page.goto(`/feel-preview?state=${state}`);

test.describe("unsaved-game guard", () => {
  test("names the reward, offers Submit it and Discard, and Escape keeps the game", async ({ page }) => {
    await go(page, "unsaved-guard");
    const dialog = page.getByRole("dialog", { name: "Game not saved" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Your last game isn't saved. It won't count toward your 25 G$.");
    await expect(dialog.getByRole("button", { name: "Submit it" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Discard" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });
});

test.describe("streak badge prompt (game over)", () => {
  test("offers the reached tier with its Claim button and the time note", async ({ page }) => {
    await go(page, "streak-prompt");
    const prompt = page.getByTestId("streak-prompt");
    await expect(prompt).toContainText("7-day streak! Claim your badge");
    await expect(prompt).toContainText("Claim before your streak ends");
    await expect(prompt.getByRole("button", { name: "Claim" })).toBeEnabled();
  });

  test("shows the claiming state while the claim runs", async ({ page }) => {
    await go(page, "streak-prompt-claiming");
    await expect(page.getByTestId("streak-prompt").getByRole("button")).toBeDisabled();
    await expect(page.getByTestId("streak-prompt").getByRole("button")).toContainText("Claiming");
  });

  test("a failed claim says so in a friendly line and can be retried", async ({ page }) => {
    await go(page, "streak-prompt-error");
    const prompt = page.getByTestId("streak-prompt");
    await expect(prompt.getByRole("alert")).toContainText("Nothing was lost");
    await expect(prompt.getByRole("button", { name: "Try again" })).toBeEnabled();
  });
});

test.describe("profile streak badges", () => {
  test("earned tiers are coloured, the reached one has a Claim, the rest say how many days are left", async ({ page }) => {
    await go(page, "streak-card");
    const card = page.locator("section.streak-badges");
    await expect(card.getByRole("heading", { name: "Streak badges" })).toBeVisible();
    await expect(card.locator(".streak-badges__tile--earned")).toHaveCount(1);
    await expect(card.locator(".streak-badges__tile--earned")).toContainText("3-Day Streak");
    await expect(card.getByRole("button", { name: "Claim the 7-Day Streak badge" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Claim the 14-Day Streak badge" })).toBeVisible();
    await expect(card.locator(".streak-badges__tile--locked")).toContainText("Play 14 more days");
  });
});
