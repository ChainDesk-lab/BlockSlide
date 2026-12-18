// Pip modal behaviour in a real browser (feel-preview on a running dev server with NEXT_PUBLIC_GAME_FEEL_V2=1).
import { test, expect, type Page } from "@playwright/test";

const go = (page: Page, state: string) => page.goto(`/feel-preview?state=${state}`);
const dialog = (page: Page) => page.locator(".modal[role='dialog']");

test.describe("game-over modal at 360x640", () => {
  test.use({ viewport: { width: 360, height: 640 } });

  test("is a labelled, modal dialog with focus on the primary action", async ({ page }) => {
    await go(page, "ready");
    const d = dialog(page);
    await expect(d).toBeVisible();
    await expect(d).toHaveAttribute("aria-modal", "true");
    const labelId = await d.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    await expect(page.locator(`#${labelId}`)).toHaveText("Game over");
    await expect(page.getByRole("button", { name: "Submit score" })).toBeFocused();
  });

  test("Tab stays inside the dialog and wraps", async ({ page }) => {
    await go(page, "ready");
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press(i % 2 === 0 ? "Tab" : "Shift+Tab");
      const inside = await page.evaluate(() => !!document.activeElement?.closest(".modal"));
      expect(inside, `focus left the dialog after step ${i}`).toBe(true);
    }
  });

  test("page content is inert while open", async ({ page }) => {
    await go(page, "ready");
    await expect(dialog(page)).toBeVisible();
    // Page content is inert; the dialog and its own subtree are not.
    const r = await page.evaluate(() => ({
      inertCount: document.querySelectorAll("[inert]").length,
      dialogInert: !!document.querySelector(".modal")!.closest("[inert]"),
    }));
    expect(r.inertCount).toBeGreaterThan(0);
    expect(r.dialogInert).toBe(false);
  });

  test("Escape closes to the pill and returns focus to it", async ({ page }) => {
    await go(page, "ready");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator(".gos-pill")).toBeVisible();
    await expect(page.locator(".gos-pill")).toBeFocused();
  });

  test("a tap on the backdrop closes; a tap inside does not", async ({ page }) => {
    await go(page, "ready");
    await dialog(page).click({ position: { x: 60, y: 60 } });
    await expect(dialog(page)).toBeVisible();
    await page.locator(".modal-overlay").click({ position: { x: 4, y: 4 } });
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator(".gos-pill")).toBeVisible();
  });

  test("the close button is labelled Close and closes to the pill", async ({ page }) => {
    await go(page, "ready");
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page.locator(".gos-pill")).toBeVisible();
  });

  for (const state of ["wallet-confirm", "wallet-saving", "email-saving"]) {
    test(`lock: while ${state} nothing closes it, and it says Saving`, async ({ page }) => {
      await go(page, state);
      await expect(dialog(page)).toBeVisible();
      await expect(page.locator(".gos__saving")).toHaveText("Saving…");
      await expect(page.getByRole("button", { name: "Close" })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await page.locator(".modal-overlay").click({ position: { x: 4, y: 4 } });
      await expect(dialog(page)).toBeVisible();
      await expect(page.locator(".gos-pill")).toHaveCount(0);
    });
  }

  test("fits on one screen with no scrolling, primary action visible, for every stage", async ({ page }) => {
    const states = ["ready", "ready-unverified", "best-more", "rejected", "error", "earned", "all-done", "wallet-saving"];
    for (const state of states) {
      await go(page, state);
      const r = await page.evaluate(() => {
        const m = document.querySelector(".modal") as HTMLElement | null;
        const b = document.querySelector(".modal__body") as HTMLElement | null;
        const p = document.querySelector(".modal .gos__primary") as HTMLElement | null;
        if (!m) return null;
        const mr = m.getBoundingClientRect();
        const pr = p?.getBoundingClientRect();
        return {
          inside: mr.top >= 0 && mr.bottom <= innerHeight && mr.left >= 0 && mr.right <= innerWidth,
          bodyScrolls: b ? b.scrollHeight > b.clientHeight + 1 : false,
          primaryVisible: pr ? pr.top >= 0 && pr.bottom <= innerHeight : true,
          tap: pr ? Math.min(pr.height, pr.width) : 44,
        };
      });
      expect(r, state).not.toBeNull();
      expect(r!.inside, `${state}: dialog outside the viewport`).toBe(true);
      expect(r!.bodyScrolls, `${state}: body needs to scroll at 360x640`).toBe(false);
      expect(r!.primaryVisible, `${state}: primary action off screen`).toBe(true);
      expect(r!.tap, `${state}: primary tap target under 44px`).toBeGreaterThanOrEqual(44);
    }
  });

  test("the dialog keeps one height across submit stages (no layout jump)", async ({ page }) => {
    const heights: Record<string, number> = {};
    for (const state of ["ready", "wallet-confirm", "wallet-saving", "rejected", "error"]) {
      await go(page, state);
      heights[state] = await page.evaluate(() => Math.round(document.querySelector(".modal")!.getBoundingClientRect().height));
    }
    expect(new Set(Object.values(heights)).size, JSON.stringify(heights)).toBe(1);
  });
});

test.describe("modal motion and sizing", () => {
  test("no animation under reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    await go(page, "ready");
    const anim = await page.evaluate(() => getComputedStyle(document.querySelector(".modal")!).animationName);
    expect(anim).toBe("none");
  });

  test("centred on desktop, width at most 420px", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await go(page, "ready");
    const r = await page.evaluate(() => {
      const m = document.querySelector(".modal")!.getBoundingClientRect();
      return { cx: m.left + m.width / 2, cy: m.top + m.height / 2, w: m.width };
    });
    expect(Math.abs(r.cx - 720)).toBeLessThan(2);
    expect(Math.abs(r.cy - 450)).toBeLessThan(2);
    expect(r.w).toBeLessThanOrEqual(420);
  });
});

test.describe("Christmas popup", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("is a modal: Escape dismisses it for the day", async ({ page }) => {
    await page.goto("/feel-preview?state=christmas");
    await expect(dialog(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Keep playing" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
  });
});

test.describe("game-over content", () => {
  test("the reward heading is at most two lines at 360px", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await go(page, "earned");
    const lines = await page.evaluate(() => {
      const el = document.querySelector(".gos__reward-big") as HTMLElement;
      const lh = parseFloat(getComputedStyle(el).lineHeight);
      return Math.round(el.getBoundingClientRect().height / lh);
    });
    expect(lines).toBeLessThanOrEqual(2);
  });

  test("ready: the daily preview sits right under the score, no dead gap before Submit", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await go(page, "ready");
    await expect(page.locator(".gos__daily-text")).toHaveText("4/7 today. Submit to count toward your 25 G$");
    const gap = await page.evaluate(() => {
      const head = document.querySelector(".gos__head")!.getBoundingClientRect();
      const daily = document.querySelector(".gos__daily")!.getBoundingClientRect();
      return Math.round(daily.top - head.bottom);
    });
    expect(gap).toBeLessThanOrEqual(24);
  });

  test("unverified ready: the verify note replaces the daily preview", async ({ page }) => {
    await go(page, "ready-unverified");
    await expect(page.locator(".gos__daily")).toHaveCount(0);
    await expect(page.locator(".gos__hint")).toContainText("Verify your identity");
  });

  test("the submit stages never change height (no layout jump)", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const heights: number[] = [];
    for (const state of ["ready", "wallet-confirm", "wallet-saving", "rejected", "error", "earned", "best-more"]) {
      await go(page, state);
      heights.push(await page.evaluate(() => Math.round(document.querySelector(".modal")!.getBoundingClientRect().height)));
    }
    expect(new Set(heights).size, JSON.stringify(heights)).toBe(1);
  });
});

test.describe("claim from the reward modal", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("no 'Play again without saving' on the ready stage", async ({ page }) => {
    await go(page, "ready");
    await expect(page.getByText("Play again without saving")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Submit score" })).toBeVisible();
  });

  test("while the claim is signing the dialog cannot be closed", async ({ page }) => {
    await go(page, "earned-signing");
    await expect(page.locator(".gos__claim-status")).toContainText("Confirm in your wallet");
    await expect(page.locator(".gos__saving")).toHaveText("Saving…");
    await page.keyboard.press("Escape");
    await page.locator(".modal-overlay").click({ position: { x: 4, y: 4 } });
    await expect(dialog(page)).toBeVisible();
    await expect(page.locator(".gos-pill")).toHaveCount(0);
  });

  test("claimed shows the paid amount and Play again; the streak is a badge", async ({ page }) => {
    await go(page, "earned-claimed");
    await expect(page.locator(".gos__claimed")).toContainText("+25 G$ claimed");
    await expect(page.getByRole("button", { name: "Play again" })).toBeVisible();
    await expect(page.locator(".gos__streak-badge")).toContainText("3-day streak");
  });

  test("an error keeps the run, in friendly words, with Try again", async ({ page }) => {
    await go(page, "earned-error");
    await expect(page.locator(".gos__claim-status--error")).toContainText("Nothing was lost");
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("the claim states fit at 360x640 with no scrolling", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    for (const state of ["earned-signing", "earned-claimed", "earned-error"]) {
      await go(page, state);
      const scrolls = await page.evaluate(() => {
        const b = document.querySelector(".modal__body") as HTMLElement;
        return b.scrollHeight > b.clientHeight + 1;
      });
      expect(scrolls, state).toBe(false);
    }
  });
});
