// A finished game restored on reload is judged by the chain before anything shows: a saved run is dropped,
// an open unsaved run shows the pill (no modal), an expired run is dropped with one note.
// The wallet and Celo RPC are mocked (e2e/support/celoMock.ts). Run against a dev or Preview build:
//   E2E_BASE_URL=http://localhost:3100 npx playwright test e2e/restore-unsaved-run.spec.ts
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { keccak256 } from "viem";
import { installCeloMock, PLAYER, type ChainCalls } from "./support/celoMock";

const SEED = `0x${"ab".repeat(32)}` as const;
const SEED_HASH = keccak256(SEED);
const STORAGE_KEY = `bs_user_${PLAYER.toLowerCase()}_game_state`;
const RUN_SCORE = 676;

/** A finished game, as the app persists it: 676 points, 91 moves, best tile 64. */
const finishedRun = JSON.stringify({
  seed: SEED,
  undosUsed: 0,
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

async function setUpDevice(context: BrowserContext): Promise<void> {
  // Skip first-visit prompts so they don't sit over the game.
  await context.addInitScript((player: string) => {
    localStorage.setItem("bs_device_seen_htp", "1");
    localStorage.setItem("flowstate_voting_reminder", JSON.stringify({ lastShownAt: 0, dismissedUntil: 9999999999999 }));
    localStorage.setItem(`bs_user_${player.toLowerCase()}_username_modal_dismissed`, "true");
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

test("reload with a run that was already saved on-chain: nothing restored, the stored copy is dropped", async ({ page, context }) => {
  test.setTimeout(180_000);
  const calls = await installCeloMock(context);
  await setUpDevice(context);
  // The session closed inside its window: the run was submitted.
  setChain(calls, { active: false, ageSecs: 10 * 60 });

  await openWithStoredRun(page, finishedRun);

  await expect(page.locator(".gos")).toHaveCount(0);
  await expect(pill(page)).toHaveCount(0);
  await expect(note(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBeNull();
});

test("reload with a valid unsaved run: the pill shows above the board, no modal opens", async ({ page, context }) => {
  test.setTimeout(180_000);
  const calls = await installCeloMock(context);
  await setUpDevice(context);
  // The session for this seed is still open, 10 minutes old, and the chain best is far above the run.
  setChain(calls, { active: true, ageSecs: 10 * 60, bestScore: 5736n });

  await openWithStoredRun(page, finishedRun);

  await expect(pill(page)).toBeVisible({ timeout: 30_000 });
  await expect(pill(page)).toContainText(`Unsaved game: ${RUN_SCORE}`);
  await expect(page.locator(".gos")).toHaveCount(0);
  await expect(note(page)).toHaveCount(0);

  // Tapping the pill opens the result: it can be saved from there, and it isn't marked New best (5,736 is the best).
  await pill(page).click();
  await expect(page.locator(".gos")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".gos").getByText("New best")).toHaveCount(0);
});

test("reload with an expired run: dropped, with one note that doesn't come back", async ({ page, context }) => {
  test.setTimeout(180_000);
  const calls = await installCeloMock(context);
  await setUpDevice(context);
  // The session started three hours ago and is still marked active: past the two-hour limit.
  setChain(calls, { active: true, ageSecs: 3 * 60 * 60 });

  await openWithStoredRun(page, finishedRun);

  await expect(note(page)).toBeVisible({ timeout: 30_000 });
  await expect(pill(page)).toHaveCount(0);
  await expect(page.locator(".gos")).toHaveCount(0);
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBeNull();

  // Reload: the run is gone, so the note never comes back for it.
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(playScreen(page)).toBeVisible({ timeout: 60_000 });
  await expect(note(page)).toHaveCount(0);
});

test("New best compares with the on-chain best: a run that beats it is marked, one that doesn't is not", async ({ page, context }) => {
  test.setTimeout(180_000);
  const calls = await installCeloMock(context);
  await setUpDevice(context);
  // An open unsaved run of 676 against an on-chain best of 100: the run beats it.
  setChain(calls, { active: true, ageSecs: 10 * 60, bestScore: 100n });

  await openWithStoredRun(page, finishedRun);
  await expect(pill(page)).toBeVisible({ timeout: 30_000 });
  await pill(page).click();
  await expect(page.locator(".gos")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".gos").getByText("New best")).toBeVisible();
});
