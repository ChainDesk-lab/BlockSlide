// A finished game restored on reload is judged by the chain's session before anything shows: an open session
// inside its window gives the unsaved pill; an open session past SESSION_TIMEOUT gives one note; anything else
// is dropped silently. New best is judged against the on-chain best read when the game started.
// The wallet and Celo RPC are mocked (e2e/support/celoMock.ts). Run against a dev or Preview build:
//   E2E_BASE_URL=http://localhost:3100 npx playwright test e2e/restore-unsaved-run.spec.ts
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { keccak256 } from "viem";
import { installCeloMock, PLAYER, type ChainCalls } from "./support/celoMock";

const SEED = `0x${"ab".repeat(32)}` as const;
const SEED_HASH = keccak256(SEED);
const STORAGE_KEY = `bs_user_${PLAYER.toLowerCase()}_game_state`;
const RUN_SCORE = 676;
const KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const;

/** A finished game, as the app persists it: 676 points, 91 moves, best tile 64, with the best read at its start. */
function finishedRun(bestAtStart: number | null): string {
  return JSON.stringify({
    seed: SEED,
    undosUsed: 0,
    bestAtStart,
    state: {
      board: [64, 32, 8, 2, 4, 16, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      score: RUN_SCORE,
      highestTile: 64,
      moveCount: 91,
      over: true,
      won: false,
      newTiles: [],
      mergedTiles: [],
      currentCombo: 0,
      maxCombo: 0,
    },
  });
}

async function setUpDevice(context: BrowserContext): Promise<void> {
  // Skip first-visit prompts so they don't sit over the game.
  await context.addInitScript((player: string) => {
    localStorage.setItem("bs_device_seen_htp", "1");
    localStorage.setItem("flowstate_voting_reminder", JSON.stringify({ lastShownAt: 0, dismissedUntil: 9999999999999 }));
    localStorage.setItem(`bs_user_${player.toLowerCase()}_username_modal_dismissed`, "true");
    localStorage.setItem(`blockslide_telegram_${player.toLowerCase()}`, JSON.stringify({ joined: true }));
  }, PLAYER);
}

/** Any sign the play screen has loaded: New Game, the run stats, the unsaved pill or the expired note. */
const playScreen = (page: Page) =>
  page.getByRole("button", { name: /new game/i })
    .or(page.getByText("Moves:"))
    .or(page.getByTestId("unsaved-run-pill"))
    .or(page.getByText("Your last game couldn't be saved")).first();

/** Connects the injected wallet, if the page is asking for one. Does not start a game. */
async function connect(page: Page): Promise<void> {
  const injected = page.getByRole("button", { name: "Injected" });
  const connectBtn = page.getByRole("button", { name: /connect a wallet/i });
  await expect(async () => {
    if (!(await injected.isVisible().catch(() => false))) {
      if (await connectBtn.isVisible().catch(() => false)) await connectBtn.click({ timeout: 5_000 });
    }
    await expect(injected).toBeVisible({ timeout: 3_000 }).catch(async () => {
      // Already connected after a reload: the play screen is up and there's no wallet list.
      await expect(playScreen(page)).toBeVisible({ timeout: 3_000 });
    });
  }).toPass({ timeout: 60_000 });
  if (await injected.isVisible().catch(() => false)) await injected.click();
}

/** Opens the game with a finished run already stored for this wallet, as a previous visit would have left it. */
async function openWithStoredRun(page: Page, storedRun: string | null): Promise<void> {
  await page.goto("/?tab=game", { waitUntil: "domcontentloaded" });
  await connect(page);
  await page.evaluate(([key, value]) => {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }, [STORAGE_KEY, storedRun] as const);
  await page.reload({ waitUntil: "domcontentloaded" });
  await connect(page);
  await expect(playScreen(page)).toBeVisible({ timeout: 60_000 });
}

function setChain(calls: ChainCalls, session: { active: boolean; ageSecs: number; seedHash?: `0x${string}`; bestScore?: bigint }) {
  calls.session = {
    active: session.active,
    startTime: BigInt(Math.floor(Date.now() / 1000) - session.ageSecs),
    seedHash: session.seedHash ?? SEED_HASH,
  };
  calls.bestScore = session.bestScore ?? 0n;
}

const pill = (page: Page) => page.getByTestId("unsaved-run-pill");
const note = (page: Page) => page.getByText("Your last game couldn't be saved; games must be saved within 2 hours.");
const storedRunNow = (page: Page) => page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY);

test("reload with a run that was saved on-chain: dropped silently, no note", async ({ page, context }) => {
  test.setTimeout(180_000);
  const calls = await installCeloMock(context);
  await setUpDevice(context);
  // The session closed inside its window: the run was submitted.
  setChain(calls, { active: false, ageSecs: 10 * 60 });

  await openWithStoredRun(page, finishedRun(5736));

  await expect(page.locator(".gos")).toHaveCount(0);
  await expect(pill(page)).toHaveCount(0);
  await expect(note(page)).toHaveCount(0);
  await expect.poll(() => storedRunNow(page)).toBeNull();
});

test("reload with a run saved earlier, older than 2 hours, then outscored: dropped silently, no note", async ({ page, context }) => {
  test.setTimeout(180_000);
  const calls = await installCeloMock(context);
  await setUpDevice(context);
  // Closed session, three hours old, and the chain best is now far above this run. Saved earlier: no note.
  setChain(calls, { active: false, ageSecs: 3 * 60 * 60, bestScore: 5736n });

  await openWithStoredRun(page, finishedRun(null));

  await expect(page.locator(".gos")).toHaveCount(0);
  await expect(pill(page)).toHaveCount(0);
  await expect(note(page)).toHaveCount(0);
  await expect.poll(() => storedRunNow(page)).toBeNull();
});

test("reload with a valid unsaved run: the pill shows above the board, no modal opens", async ({ page, context }) => {
  test.setTimeout(180_000);
  const calls = await installCeloMock(context);
  await setUpDevice(context);
  // The session for this seed is open and 10 minutes old.
  setChain(calls, { active: true, ageSecs: 10 * 60 });

  await openWithStoredRun(page, finishedRun(5736));

  await expect(pill(page)).toBeVisible({ timeout: 30_000 });
  await expect(pill(page)).toContainText(`Unsaved game: ${RUN_SCORE}`);
  await expect(page.locator(".gos")).toHaveCount(0);
  await expect(note(page)).toHaveCount(0);

  // Tapping the pill opens the result. The run started against 5,736, so it isn't New best.
  await pill(page).click();
  await expect(page.locator(".gos")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".gos").getByText("New best")).toHaveCount(0);
});

test("reload with an open session past SESSION_TIMEOUT: dropped, with one note that doesn't come back", async ({ page, context }) => {
  test.setTimeout(180_000);
  const calls = await installCeloMock(context);
  await setUpDevice(context);
  // Still active three hours after it started: past the two-hour limit, so it can't be saved.
  setChain(calls, { active: true, ageSecs: 3 * 60 * 60 });

  await openWithStoredRun(page, finishedRun(null));

  await expect(note(page)).toBeVisible({ timeout: 30_000 });
  await expect(pill(page)).toHaveCount(0);
  await expect(page.locator(".gos")).toHaveCount(0);
  await expect.poll(() => storedRunNow(page)).toBeNull();

  // Reload: the run is gone, so the note never comes back for it.
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(playScreen(page)).toBeVisible({ timeout: 60_000 });
  await expect(note(page)).toHaveCount(0);
});

test("New best is judged against the best read at the start: beating it shows the badge", async ({ page, context }) => {
  test.setTimeout(180_000);
  const calls = await installCeloMock(context);
  await setUpDevice(context);
  setChain(calls, { active: true, ageSecs: 10 * 60, bestScore: 100n });

  await openWithStoredRun(page, finishedRun(100));
  await expect(pill(page)).toBeVisible({ timeout: 30_000 });
  await pill(page).click();
  await expect(page.locator(".gos")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".gos").getByText("New best")).toBeVisible();
});

test("New best needs the best read at the start: a run with no start-time best shows no badge", async ({ page, context }) => {
  test.setTimeout(180_000);
  const calls = await installCeloMock(context);
  await setUpDevice(context);
  // Scores above zero, but the best wasn't read when this game started.
  setChain(calls, { active: true, ageSecs: 10 * 60, bestScore: 100n });

  await openWithStoredRun(page, finishedRun(null));
  await expect(pill(page)).toBeVisible({ timeout: 30_000 });
  await pill(page).click();
  await expect(page.locator(".gos")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".gos").getByText("New best")).toHaveCount(0);
});

test("a new game keeps the best read when it started, even if the chain best changes mid-game", async ({ page, context }) => {
  test.setTimeout(240_000);
  const calls = await installCeloMock(context);
  await setUpDevice(context);
  // Starting reads 1,000,000,000 as the best. The best moves to 0 during the game; the badge must not follow it.
  setChain(calls, { active: false, ageSecs: 0, bestScore: 1_000_000_000n });

  await openWithStoredRun(page, null);
  await page.getByRole("button", { name: /new game/i }).first().click({ timeout: 30_000 });
  await expect(page.getByText("Moves:")).toBeVisible({ timeout: 60_000 });
  calls.bestScore = 0n;

  const sheet = page.locator(".gos");
  for (let round = 0; round < 400 && !(await sheet.isVisible().catch(() => false)); round++) {
    for (let j = 0; j < 10; j++) await page.keyboard.press(KEYS[(round * 7 + j * 3 + (j % 2)) % 4]);
  }
  await expect(sheet).toBeVisible({ timeout: 60_000 });
  await expect(sheet.getByText("New best")).toHaveCount(0);
});
