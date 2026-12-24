"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useAuth } from "./auth/AuthContext";
import { popupDue } from "./lib/modalControl";
import { getDeviceStorage, setDeviceStorage, getUserStorage, setUserStorage } from "./lib/unifiedStorage";
import { migrateStorageKeys } from "./lib/storageMigration";
import Board from "./components/Board";
import GameControls from "./components/GameControls";
import { UndoReminderModal } from "./components/UndoReminder";
import { useToast } from "./contexts/ToastContext";
import { MOVE_PAUSE_MS } from "./lib/toastQueue";
import { useUndoPrice } from "./hooks/useUndoPrice";
import { tightBoardText, undoReminderKind, type UndoReminderKind } from "./lib/undoReminders";
import { chargeRewind, rewindOffer as canOfferRewind, rewindTarget } from "./lib/rewind";
import Home from "./components/Home";
import HowToPlay from "./components/HowToPlay";
import IdentityGate from "./components/IdentityGate";
import Leaderboard from "./components/Leaderboard";
import SignInModal from "./components/SignInModal";
import Shop from "./components/Shop";
import { ComboMeter, LiveStanding, PodiumTeaser, ReadyToClimb, RunStatsBar, SubmitScoreCard, YourStats, useRunTimer } from "./components/PlayPanels";
import UsernameEditor from "./components/UsernameEditor";
import UsernameModal from "./components/UsernameModal";
import Notice from "./components/Notice";
import { BoltIcon, TrophyIcon } from "./components/icons";
import { useGame, forgetPersistedGame } from "./hooks/useGame";
import { restoredRunVerdict, isNewBest, type RestoredVerdict } from "./lib/restoredRun";
import { readBestAtStart } from "./lib/bestAtStart";
import { TARGET_CHAIN } from "./lib/constants";
import { usePublicClient } from "wagmi";
import UnsavedRunPill from "./components/UnsavedRunPill";
import { useNowSeconds } from "./hooks/useNowSeconds";
import { endedForSave, expiryView, testAgeOverrideSecs } from "./lib/sessionExpiry";
import { SessionExpiryBanner, SessionExpiredNotice, SessionLeftChip } from "./components/SessionExpiryBanner";
import { useGameSession } from "./hooks/useGameSession";
import { useIdentity } from "./hooks/useIdentity";
import { useUsername } from "./hooks/useUsername";
import { usePlayerRegistration } from "./hooks/usePlayerRegistration";
import { useUndoCredits } from "./hooks/useUndoCredits";
import { useUndoAvailability } from "./hooks/useUndoAvailability";
import { useFeatureNotifications } from "./hooks/useFeatureNotifications";
import { useFlowstateVotingContext } from "./contexts/FlowstateVotingContext";
import { logSubmit } from "./lib/submitLog";
import SubmitDebugPanel from "./components/SubmitDebugPanel";
import { VerifyPromptModal, TELEGRAM_URL } from "./components/PromptModals";
import { useGamesStarted } from "./hooks/useGamesStarted";
import { useChallenge, useChallengePlay, readActiveChallenge, writeActiveChallenge, type ActiveChallenge } from "./hooks/useChallenges";
import { ChallengeBanner, ChallengeShareCard, canPlay } from "./components/Challenges";
import { ID_RE } from "./lib/challenges";
import { CHALLENGES_ENABLED } from "./lib/challengeFlag";
import { verificationGate, recordGameStarted, FREE_UNVERIFIED_GAMES } from "./lib/verificationGate";
import { nextPrompt, isTelegramDue, markTelegramShown, markTelegramJoined, dismissTelegramForWeek, isNewGameStart } from "./lib/promptSequence";
import { sounds } from "./lib/sounds";
import JourneyMap from "./components/JourneyMap";
import { useTodayGames } from "./hooks/useTodayGames";
import { useJourneyTotals } from "./hooks/useJourneyTotals";
import { EMPTY_PROGRESS, isGameFeelV2, readProgress, recordGame, writeProgress, type GameFeelProgress } from "./lib/gameFeel";
import { capReached, capTitle, christmasDay, pipDayFor, type DailyView } from "./lib/dailyReward";
import FeedbackPip from "./components/FeedbackPip";
import { feedbackPopupDue } from "./lib/feedbackPopup";
import { useDailyProgress, useClaimable, useStreak, useSubmitReward } from "./hooks/useDailyRewards";
import DailyChip from "./components/DailyChip";
import { useClaimDailyRewards } from "./hooks/useClaimDailyRewards";
import { useGoodDollarIdentity } from "./hooks/useGoodDollarIdentity";
import ScoreGain from "./components/ScoreGain";
import ChristmasPip from "./components/ChristmasPip";
import GameOverSheet from "./components/GameOverSheet";
import { renderLine, submitStage, tierFor, celebrationLine, progressCopy, type Tier, readRecent, rememberLines, readLastSubmitted, writeLastSubmitted, type Line, type ProgressCopy } from "./lib/celebration";

type View = "home" | "game" | "leaderboard" | "shop";

export default function App() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { address, isConnected, isFundingWallet, authType } = useAuth();
  const {
    status: identityStatus,
    isVerifiedForSubmission,
    refetch: refetchIdentity,
    markPending: markIdentityPending,
  } = useIdentity();

  // Migrate old storage keys to new unified format (run once per address)
  useEffect(() => {
    migrateStorageKeys(address);
  }, [address]);

  // Log auth state changes for debugging wallet connection issues
  useEffect(() => {
    if (isConnected || address) {
      console.log("[App] Auth state:", {
        isConnected,
        address: address ? `${address.slice(0, 6)}...${address.slice(-4)}` : "none",
        timestamp: new Date().toISOString(),
      });
    }
  }, [isConnected, address]);

  // Trigger Flowstate voting reminder after a successful score submission
  const { triggerVotingReminder, isOpen: voteOpen } = useFlowstateVotingContext();
  useEffect(() => {
    const handleScoreSubmitted = () => {
      // Small delay to let the success toast show first
      setTimeout(() => {
        triggerVotingReminder();
      }, 500);
    };

    window.addEventListener("scoreSubmitted", handleScoreSubmitted);
    return () => window.removeEventListener("scoreSubmitted", handleScoreSubmitted);
  }, [triggerVotingReminder]);

  // Which screen is showing. Game state/hooks live at this level so navigating
  // away and back never resets an in-progress game.
  // View is DERIVED from the tab URL param only; no internal state mirror.
  // Router.replace() is the ONLY mechanism that changes the tab.
  const tabParam = searchParams.get("tab") || "home";
  const view = (tabParam === "game" || tabParam === "leaderboard" || tabParam === "shop" ? tabParam : "home") as View;

  const [showHowToPlay, setShowHowToPlay] = useState<boolean>(() =>
    !getDeviceStorage("seen_htp")
  );
  const closeHowToPlay = () => {
    setDeviceStorage("seen_htp", "1");
    setShowHowToPlay(false);
  };
  const boardWrapperRef = useRef<HTMLDivElement>(null);
  const bestClient = usePublicClient({ chainId: TARGET_CHAIN.id });
  const { state, seed, startNewGame, clearGame, isInitialized, lastDirection, canUndo, undoLastMove, setMovesLocked, rewindTo, hasCheckpoint, undosUsed, endGame, restoredRun, bestAtStart: startBest } = useGame(address, view === "game", boardWrapperRef);
  const liveNowSecs = useNowSeconds();
  // Test-only: ?sessionAgeMin=N treats the session as N minutes old (Preview and dev builds only; see testOverride.mjs).
  const [ageOverrideSecs, setAgeOverrideSecs] = useState<number | null>(null);
  useEffect(() => {
    setAgeOverrideSecs(testAgeOverrideSecs(window.location.search, process.env.NEXT_PUBLIC_SESSION_TEST_OVERRIDE));
  }, []);
  const nowSecs = liveNowSecs;

  // A phone held sideways has no room for the header and the board together (the header stops
  // being sticky there, see index.css), so bring the whole board into view. Must match the CSS query.
  const hasBoard = !!state;
  useEffect(() => {
    if (view !== "game" || !hasBoard) return;
    const mq = window.matchMedia("(orientation: landscape) and (max-height: 500px) and (max-width: 960px)");
    const bringBoardIntoView = () => {
      if (mq.matches) boardWrapperRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    };
    bringBoardIntoView();
    mq.addEventListener("change", bringBoardIntoView);
    return () => mq.removeEventListener("change", bringBoardIntoView);
  }, [view, hasBoard]);
  const {
    phase,
    isPending,
    isSwitchPending,
    isWrongChain,
    error,
    issue,
    reportProblem,
    startSession,
    submitScore,
    spendUndoCredit,
    reset,
    onChainSession,
    sessionExpiresAt,
    sessionExpired,
    sessionStuck,
    switchToTargetChain,
  } = useGameSession();

  // ── Username ────────────────────────────────────────────────────────────────
  // On connect we read the username from the contract. If it's empty, prompt the
  // user to choose one via a modal; if they already have one it loads silently
  // and shows in the header. Dismissed-per-wallet and persisted to storage.
  const { username, isLoading: usernameLoading } = useUsername();
  const DISMISSED_KEY = "username_modal_dismissed";
  const [usernameModalDismissed, setUsernameModalDismissed] = useState(false);

  // Referrals: ?ref= is still captured (useRefCapture), but nothing sends a transaction on
  // connect. The old automatic registerReferrer call used a wrong function selector, so it always
  // reverted, cost the player gas, and re-prompted on every visit. Registering a referrer needs an
  // explicit, reviewed player action.

  // Capture every authenticated wallet in the off-chain registry so it appears
  // on the leaderboard even before any on-chain username or score.
  usePlayerRegistration(username);

  // ── Undo ──────────────────────────────────────────────────────────────────
  // One on-chain credit per undo: consumeUndo(player) is confirmed first, and only then is the move taken
  // back. A failed, rejected or reverted transaction leaves the board and the credit as they were. The
  // board takes no moves while the transaction confirms.
  const { undoCredits, refetchUndoCredits } = useUndoCredits(address as `0x${string}` | undefined);
  const undo = useUndoAvailability();
  const [undoPending, setUndoPending] = useState(false);
  const undosLeft = undoCredits ?? null;
  const handleUndo = async () => {
    if (!undo.available || !canUndo || undoPending || undosLeft === null || undosLeft <= 0n) return;
    setUndoPending(true);
    setMovesLocked(true);
    try {
      const spent = await spendUndoCredit();
      if (spent && undoLastMove()) sounds.slide();
    } finally {
      setMovesLocked(false);
      setUndoPending(false);
      refetchUndoCredits();
    }
  };

  useEffect(() => {
    // On wallet change, read the dismiss state from storage.
    if (!address) {
      setUsernameModalDismissed(false);
      return;
    }
    const dismissed = getUserStorage(address, DISMISSED_KEY) === "true";
    setUsernameModalDismissed(dismissed);
  }, [address]);

  const showUsernameModal =
    !!address && !isWrongChain && !usernameLoading && !username && !usernameModalDismissed && !isFundingWallet;

  // ── Sound effects ──────────────────────────────────────────────────────────
  const prevStateRef = useRef(state);
  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = state;
    if (!state || !prev) return;
    if (state.won && !prev.won)              sounds.win();
    else if (state.over && !prev.over)       sounds.gameOver();
    else if (state.score > prev.score)       sounds.merge(state.highestTile);
    else if (state.moveCount > prev.moveCount) sounds.slide();
    if (state.newTiles.length > 0 && state.moveCount > 0) sounds.spawn();
  }, [state]);

  // ── Game actions ───────────────────────────────────────────────────────────
  // New Game always works — no wallet required. Blockchain features (on-chain
  // score submission) activate only when wallet is connected + contract deployed.
  // ── Verification gate: a few free games, then GoodDollar face verification ──
  const { gamesStarted, refresh: refreshGamesStarted } = useGamesStarted(address);
  const gate = verificationGate({ status: identityStatus, canSubmit: isVerifiedForSubmission, gamesStarted });
  const [verifyRequired, setVerifyRequired] = useState<{ freeGames: number; pending: boolean } | null>(null);

  // ── Challenges (docs/design/CHALLENGES.md) ─────────────────────────────────
  // A challenge opens from /?tab=game&challenge=<id> (the /challenge/<id> page links here). Once the
  // player taps Play, the challenge is also kept on the device for this wallet, so leaving the game
  // tab (which drops ?challenge=) doesn't lose it, and its result is reported when the game is submitted.
  const challengeParam = searchParams.get("challenge");
  const paramChallengeId = CHALLENGES_ENABLED && challengeParam && ID_RE.test(challengeParam) ? challengeParam : null;
  const [activeChallenge, setActiveChallenge] = useState<ActiveChallenge | null>(null);
  useEffect(() => { setActiveChallenge(CHALLENGES_ENABLED ? readActiveChallenge(address) : null); }, [address]);
  const [challengeClosed, setChallengeClosed] = useState<string | null>(null);
  const challengeId = paramChallengeId ?? activeChallenge?.id ?? null;
  const { data: challengeData } = useChallenge(challengeId);
  const challenge = challengeData?.challenge ?? null;
  const challengePlay = useChallengePlay({
    challenge,
    active: activeChallenge,
    gameSeed: seed,
    sessionSeedHash: onChainSession?.active ? (onChainSession.seedHash as string) : null,
  });
  const [lastSubmit, setLastSubmit] = useState<{ txHash: `0x${string}`; score: number; highestTile: number; moves: number } | null>(null);
  const scoreRef = useRef(0);
  scoreRef.current = state?.score ?? 0;
  useEffect(() => {
    // The run comes with the event (the submit path sends the saved run), so every success route celebrates the same score.
    const onSubmitted = (e: Event) => {
      const d = (e as CustomEvent<{ txHash?: `0x${string}`; score?: number; highestTile?: number; moves?: number; route?: string }>).detail;
      logSubmit("app", `scoreSubmitted received route=${d?.route ?? "none"} txHash=${d?.txHash ? "yes" : "no"}`);
      if (d?.txHash) setLastSubmit({ txHash: d.txHash, score: d.score ?? scoreRef.current, highestTile: d.highestTile ?? 0, moves: d.moves ?? 0 });
    };
    window.addEventListener("scoreSubmitted", onSubmitted);
    return () => window.removeEventListener("scoreSubmitted", onSubmitted);
  }, []);
  const closeChallenge = () => {
    setChallengeClosed(challengeId);
    if (activeChallenge && !challengePlay.onChallengeBoard) { writeActiveChallenge(address, null); setActiveChallenge(null); }
    if (paramChallengeId) router.replace("/?tab=game", { scroll: false });
  };
  const playChallenge = () => {
    if (!challenge || !address) return;
    const next = { id: challenge.id, seed: challenge.seed as `0x${string}` };
    writeActiveChallenge(address, next);
    setActiveChallenge(next);
    handleNewGame(next.seed);
  };

  // The New Game button. An ordinary game ends any challenge kept on the device, unless that
  // challenge game is still unfinished. (Not handleNewGame itself: a click would pass its event as the seed.)
  const newOrdinaryGame = () => {
    if (activeChallenge && !challengePlay.onChallengeBoard) { writeActiveChallenge(address, null); setActiveChallenge(null); }
    void handleNewGame();
  };

  // With `challengeSeed`, the game is a challenge game on that seed (useGameSession.startSession).
  const handleNewGame = async (challengeSeed?: `0x${string}`) => {
    // Unverified players: re-read the count just before starting (waiting at most ~3 s), then
    // block once the free games are used up. A read that fails or times out is unknown, and
    // unknown never blocks, even if an older count is cached. Verified players skip this.
    const gated = !isVerifiedForSubmission && identityStatus !== "loading" && identityStatus !== "no-wallet";
    if (gated) {
      const fresh = await refreshGamesStarted();
      const g = verificationGate({ status: identityStatus, canSubmit: false, gamesStarted: fresh });
      if (g.kind === "blocked") {
        setVerifyRequired({ freeGames: FREE_UNVERIFIED_GAMES, pending: g.pending });
        return;
      }
    }
    console.log(`[App] handleNewGame called, current seed=${seed ? seed.slice(0, 10) + "..." : "null"}`);
    sounds.newGame();
    reset();
    // clearGame is called inside the callback so it only runs after all
    // pre-flight checks pass — prevents wiping localStorage when startSession
    // returns early (e.g. active session on-chain), which would cause a seed
    // mismatch when the user later tries to submit their existing game.
    // The wallet's on-chain best, read as the game starts and stored with it: New best is judged against this,
    // never against a later value. Read in parallel with the seed; null if it can't be read in time (no badge).
    const bestRead = address && bestClient ? readBestAtStart(bestClient, address) : Promise.resolve(null);
    startSession(async (newSeed) => {
      const bestOnChain = await bestRead;
      console.log(`[App] Callback received newSeed=${newSeed ? newSeed.slice(0, 10) + "..." : "null"}`);
      // Count the game on this device too, so the gate also sees games that are never submitted.
      // Keyed by seed, so resuming a session that's already counted doesn't count it again.
      if (gated && address) recordGameStarted(address, newSeed);
      clearGame();
      startNewGame(newSeed, bestOnChain);
      console.log(`[App] startNewGame completed, seed hook should now have: ${newSeed ? newSeed.slice(0, 10) + "..." : "null"}`);
    }, challengeSeed ? { seed: challengeSeed } : undefined);
  };

  // Save now (expiry banner): end the run and submit what's on the board. The hook still checks the session on-chain.
  const saveNow = () => {
    if (!state || state.over || state.won) return;
    const ended = endedForSave(state);
    endGame();
    submitScore(ended!, (seed as `0x${string}` | null) ?? null, undosUsed, undo.available);
  };

  const handleSubmit = () => {
    if (!state) return; // no finished game to submit: the button isn't shown then
    console.log(`[App] handleSubmit with seed=${seed ? seed.slice(0, 10) + "..." : "missing"}`);
    // The undos used in this game are passed on with the availability flag; the hook refuses to submit when
    // undos were taken but undo-at-submit is not available (undoClaimBlocker). The contract rejects a claim
    // above the player's credits and records nothing. A missing seed is reported by the hook (submitScoreOnce).
    submitScore(state, (seed as `0x${string}` | null) ?? null, undosUsed, undo.available);
  };

  // Save & new game: submit the finished run through the normal submit flow. Once that save is confirmed,
  // start a new session. A failed save clears the request, so nothing starts later by surprise.
  const [startAfterSave, setStartAfterSave] = useState(false);
  const saveAndNew = () => {
    if (!state || !(state.over || state.won)) return;
    setStartAfterSave(true);
    handleSubmit();
  };
  useEffect(() => { if (startAfterSave && error) setStartAfterSave(false); }, [startAfterSave, error]);
  useEffect(() => {
    if (startAfterSave && phase === "done" && lastSubmit) { setStartAfterSave(false); void newOrdinaryGame(); }
  }, [startAfterSave, phase, lastSubmit]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-clear stale error messages when the session expires so the user
  // isn't stuck seeing "Your session expired" with no way to dismiss it.
  // Keeps a shown reason (e.g. "session expired, start a new game") instead of clearing it.
  useEffect(() => {
    if (sessionExpired && !issue?.action) reset();
  }, [sessionExpired, reset, issue]);

  const gameEnded = state && (state.over || state.won);
  // Session time left, from the chain's start time. Only while a run is live and its session is open.
  const expiry = onChainSession?.active
    ? expiryView(Number(onChainSession.startTime), ageOverrideSecs !== null ? Number(onChainSession.startTime) + ageOverrideSecs : nowSecs)
    : null;
  const runLive = !!state && !state.over && !state.won;
  const stuckActive = phase === "active" && !state;
  const elapsedMs = useRunTimer(state, seed);
  const controlPhase =
    // stuckActive: on-chain session exists but local game state is gone
    (stuckActive && !sessionExpired) ? "active" :
    // session expired → unlock New Game regardless of phase/stuckActive
    (stuckActive || sessionExpired) ? "idle" :
    // Game over and the chain shows a live session: Submit must be usable even if
    // the local phase never left "starting"/"idle". submitScore re-checks the
    // session and seed on-chain before sending, so this can't send a bad score.
    (gameEnded && onChainSession?.active && (phase === "starting" || phase === "idle")) ? "active" :
    phase;
  // The board's one contextual button (lib/boardButton.ts). Out of moves, the Undo/Rewind popup decides what it shows.
  const getMore = () => router.push("/?tab=shop&category=power-ups&from=game");
  const controlProps = {
    state, phase: controlPhase, isPending, isWrongChain, identityStatus, canSubmitScore: isVerifiedForSubmission,
    onNewGame: newOrdinaryGame, onSubmit: handleSubmit, undoAvailable: undo.available, undoCredits: undosLeft, canUndo,
    onUndo: handleUndo,
    undoPending,
  } as const;

  // ── Undo reminders (Pip, only when Undo is on). Each kind at most once per game; the popup never
  // stacks on another popup, and the game-over sheet waits until the out-of-moves popup is closed.
  const undoPrice = useUndoPrice();
  // Rewind: once per game. A failed second charge is kept, so the retry pays only the rest.
  const [rewoundSeed, setRewoundSeed] = useState<string | null>(null);
  const [rewindPending, setRewindPending] = useState<{ seed: string; charged: number } | null>(null);
  const rewindUsed = !!seed && rewoundSeed === seed;
  const pendingCharges = rewindPending && rewindPending.seed === seed ? rewindPending.charged : 0;
  const rewindTargetNow = state ? rewindTarget(state.moveCount) : null;
  const rewindOfferNow = canOfferRewind({
    moveCount: state?.moveCount ?? 0,
    usedThisGame: rewindUsed,
    hasCheckpoint: rewindTargetNow !== null && hasCheckpoint(rewindTargetNow),
    credits: undosLeft,
    pendingCharges,
  });
  const reminderKind = undoReminderKind({ enabled: undo.available, state, sessionExpired, stuckActive, credits: undosLeft, rewindOffer: rewindOfferNow, rewindUsed });
  const remindedRef = useRef<Set<string>>(new Set());
  const [openReminder, setOpenReminder] = useState<{ key: string; kind: UndoReminderKind } | null>(null);
  const { showToast, setNotificationsGated } = useToast();
  useEffect(() => {
    if (!reminderKind || !seed) return;
    const key = `${seed}:${reminderKind}`;
    if (remindedRef.current.has(key)) return;
    remindedRef.current.add(key);
    // The tight-board hint is a non-modal toast: it queues behind any move in progress.
    if (reminderKind === "tight-board") showToast(tightBoardText(undosLeft ?? 0n), "info");
    else setOpenReminder({ key, kind: reminderKind });
  }, [reminderKind, seed, showToast, undosLeft]);
  // Notifications wait while a move sequence is in progress; they release after a pause or when the game ends.
  const [lastMoveAt, setLastMoveAt] = useState<number | null>(null);
  useEffect(() => {
    if (state && !gameEnded) setLastMoveAt(Date.now());
  }, [state?.moveCount, gameEnded]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (lastMoveAt === null) return;
    setNotificationsGated(!gameEnded);
    const t = setTimeout(() => setNotificationsGated(false), MOVE_PAUSE_MS);
    return () => clearTimeout(t);
  }, [lastMoveAt, gameEnded, setNotificationsGated]);
  useEffect(() => () => setNotificationsGated(false), [setNotificationsGated]);
  const reminderOpen = !!openReminder && reminderKind === openReminder.kind;
  const closeReminder = useCallback(() => setOpenReminder(null), []);
  const handleRewind = async () => {
    if (!seed || !state || undoPending || rewindUsed || !undo.available) return;
    const target = rewindTarget(state.moveCount);
    if (target === null || !hasCheckpoint(target)) return;
    setUndoPending(true);
    setMovesLocked(true);
    try {
      // The rewind happens only after every charge has confirmed.
      const { done, charged } = await chargeRewind({ alreadyCharged: pendingCharges, spend: spendUndoCredit });
      if (!done) { setRewindPending({ seed, charged }); return; }
      setRewindPending(null);
      if (rewindTo(target)) { setRewoundSeed(seed); sounds.slide(); }
    } finally {
      setMovesLocked(false);
      setUndoPending(false);
      refetchUndoCredits();
    }
  };

  // ── Game feel v2 (NEXT_PUBLIC_GAME_FEEL_V2): game-over sheet, celebration, daily progress ──
  // Reads and records only; the submit hook is unchanged.
  const gameFeelV2 = isGameFeelV2(process.env.NEXT_PUBLIC_GAME_FEEL_V2);
  const [feelProgress, setFeelProgress] = useState<GameFeelProgress>(EMPTY_PROGRESS);
  const [journeyOpen, setJourneyOpen] = useState(false);
  const [celeb, setCeleb] = useState<{ txHash: `0x${string}`; line: Line; tierBest: boolean; tier: Tier; recent: string[]; seed: number; run: { score: number; highestTile: number; moves: number } } | null>(null);
  const gamesAtEnd = useRef<number | null>(null);
  const rewardsLeftAtEnd = useRef<number | null>(null);
  useEffect(() => { setFeelProgress(readProgress()); }, []);
  const feelScore = state?.score, feelMoves = state?.moveCount, feelTile = state?.highestTile, feelWon = !!state?.won;
  const feelAddress = gameFeelV2 ? (address as `0x${string}` | undefined) : undefined;
  const { daily: dailyView, raw: dailyRaw } = useDailyProgress(feelAddress);
  const { games: todayGames } = useTodayGames(feelAddress, dailyRaw ? Number(dailyRaw.day) : undefined);
  const journeyTotals = useJourneyTotals(feelAddress);
  // The reward modal claims directly (no trip to the profile).
  const claimer = useClaimDailyRewards();
  const { claimable, refetch: refetchClaimable } = useClaimable(feelAddress);
  const { startVerification } = useGoodDollarIdentity();
  const streakInfo = useStreak(feelAddress);

  // A finished run restored from storage on load is held until the chain says whether it can still be saved
  // (lib/restoredRun.ts). It never opens the modal by itself: an unsaved run shows the pill above the board.
  const [restoreDecision, setRestoreDecision] = useState<{ seed: string; verdict: RestoredVerdict } | null>(null);
  const [restoreOpenSeed, setRestoreOpenSeed] = useState<string | null>(null);
  const [restoreTimedOut, setRestoreTimedOut] = useState(false);
  const [expiredNote, setExpiredNote] = useState(false);
  const restoreHold = gameFeelV2 && !!restoredRun && !!gameEnded && !!seed && restoreOpenSeed !== seed;
  const restoreSession = onChainSession as { active: boolean; startTime: bigint; seedHash: `0x${string}` } | undefined;
  useEffect(() => {
    if (!restoreHold || restoreSession !== undefined) return;
    const t = setTimeout(() => setRestoreTimedOut(true), 8_000);
    return () => clearTimeout(t);
  }, [restoreHold, restoreSession]);
  useEffect(() => {
    if (!restoreHold || !state || !seed) return;
    const verdict = restoredRunVerdict({
      seed,
      session: restoreSession ? { active: restoreSession.active, startTime: Number(restoreSession.startTime), seedHash: restoreSession.seedHash } : undefined,
      nowSecs,
      readTimedOut: restoreTimedOut,
    });
    if (verdict === "wait") return;
    if (restoreDecision?.seed === seed && restoreDecision.verdict === verdict) return;
    setRestoreDecision({ seed, verdict });
    if (verdict === "saved" || verdict === "expired") {
      if (verdict === "expired") setExpiredNote(true);
      clearGame();
    }
  }, [restoreHold, state, seed, restoreSession, nowSecs, restoreTimedOut, restoreDecision, clearGame]);
  const restorePillVisible = restoreHold && restoreDecision?.seed === seed && restoreDecision.verdict === "pill";
  const submitted = phase === "done" && !!lastSubmit;
  const submitReward = useSubmitReward(gameFeelV2 && submitted ? lastSubmit!.txHash : null, feelAddress);
  const dailyRef = useRef<DailyView | null>(null);
  dailyRef.current = dailyView;
  const verifiedRef = useRef(false);
  verifiedRef.current = isVerifiedForSubmission;

  // At game end: snapshot the best before this game and today's counters, so the copy is stable after the submit.
  useEffect(() => {
    if (!gameFeelV2) return;
    if (!gameEnded || feelScore === undefined || feelMoves === undefined || feelTile === undefined) {
      setCeleb(null);
      return;
    }
    const rec = recordGame(readProgress(), { score: feelScore, highestTile: feelTile, moveCount: feelMoves });
    if (rec.recorded) writeProgress(rec.progress);
    setFeelProgress(rec.progress);
    gamesAtEnd.current = dailyRef.current?.gamesToday ?? null;
    rewardsLeftAtEnd.current = dailyRef.current?.rewardsLeft ?? null;
  }, [gameFeelV2, gameEnded, feelScore, feelMoves, feelTile, feelWon]);


  // After a confirmed submit: choose the tier line once (never repeating the last five), then remember it.
  const celebrated = useRef<string | null>(null);
  useEffect(() => {
    if (!gameFeelV2) return;
    if (!lastSubmit || phase !== "done" || celebrated.current === lastSubmit.txHash) {
      if (lastSubmit) logSubmit("app", `celebrate skipped: phase=${phase} alreadyCelebrated=${celebrated.current === lastSubmit.txHash}`);
      return;
    }
    celebrated.current = lastSubmit.txHash;
    logSubmit("app", `celebrate: score=${lastSubmit.score} tile=${lastSubmit.highestTile} moves=${lastSubmit.moves}`);
    const recent = readRecent();
    const lastSubmitted = readLastSubmitted();
    // Without the chain's best, the tier stays neutral: no "best" and no "better than last" claim.
    const tier = startBest === null ? "lower" : tierFor(lastSubmit.score, startBest, lastSubmitted);
    const seed = feelProgress.games + lastSubmit.score;
    // No rewards left today (verified, qualifying score): the all-done pool, which never mentions earning.
    const allDone = verifiedRef.current && rewardsLeftAtEnd.current !== null && rewardsLeftAtEnd.current <= 0
      && lastSubmit.score >= (dailyRef.current?.minScore ?? 500);
    const template = celebrationLine({ tier, allDone, recent, seed });
    const run = { score: lastSubmit.score, highestTile: lastSubmit.highestTile, moves: lastSubmit.moves };
    // The no-repeat memory keeps the template, so a filled-in line can come back with new numbers.
    const line = { ...template, text: renderLine(template.text, { score: run.score, tile: run.highestTile, moves: run.moves, delta: lastSubmitted !== null ? lastSubmit.score - lastSubmitted : 0 }) };
    writeLastSubmitted(lastSubmit.score);
    rememberLines([template.text]);
    setCeleb({ txHash: lastSubmit.txHash, line, tierBest: tier === "best", tier, recent, seed, run });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, lastSubmit]);

  // V8: a qualifying score earns the reward on-chain; the profile card claims it later.
  const earnedG = gameFeelV2 && submitReward.status === "earned" ? submitReward.rewardG : null;
  // The sheet can collapse to a pill after the game ends; a new game end reopens it.
  const [sheetCollapsed, setSheetCollapsed] = useState(false);
  useEffect(() => { setSheetCollapsed(false); }, [gameEnded]);
  // A confirmed save clears the stored run, so a reload can't bring it back.
  useEffect(() => {
    if (phase === "done" && lastSubmit && address) forgetPersistedGame(address);
  }, [phase, lastSubmit, address]);
  // A confirmed save is the celebration: once it exists, nothing in the phase can bring back Submit or an error.
  const sheetStage = gameEnded && !restoreHold
    ? (celeb ? "done" : phase === "done" ? "saving" : submitStage({ gameEnded: true, phase, error, isEmail: authType === "magic" }))
    : null;
  const sheetHint = !isConnected
    ? "Connect your wallet to submit your score on-chain"
    : !isVerifiedForSubmission
      ? (identityStatus === "verified"
          ? "Your GoodDollar verification is on a different wallet. Switch to it to submit."
          : "Verify your identity to submit your score on-chain")
      : null;
  const celebProgress: ProgressCopy | null = celeb && gameFeelV2 ? progressCopy({
    verified: isVerifiedForSubmission,
    score: celeb.run.score,
    minScore: dailyView?.minScore ?? 500,
    rewardG: dailyView?.rewardG ?? 25,
    rewardsPerPlayer: dailyView?.rewardsPerPlayer ?? 4,
    rewardsLeft: Math.max(0, (rewardsLeftAtEnd.current ?? dailyView?.rewardsLeft ?? 0) - (earnedG !== null ? 1 : 0)),
    gamesToday: (gamesAtEnd.current ?? (dailyView ? dailyView.gamesToday : 0)) + (isVerifiedForSubmission && celeb.run.score >= (dailyView?.minScore ?? 500) ? 1 : 0),
    gamesPerReward: dailyView?.gamesPerReward ?? 7,
    earnedG,
    known: !!dailyView && dailyView.enabled,
  }, celeb.seed, celeb.recent) : null;
  const playFromJourney = () => { setJourneyOpen(false); newOrdinaryGame(); };
  const pipDate = searchParams.get("pipDate");
  const showChristmas = gameFeelV2 && christmasDay(new Date(), pipDate);
  const christmasDayKey = pipDayFor(new Date(), pipDate);
  // The Christmas popup arms after the first finished game on 25 Dec WAT and shows once the results sheet closes.
  const [christmasArmed, setChristmasArmed] = useState(false);
  useEffect(() => { if (gameEnded && showChristmas) setChristmasArmed(true); }, [gameEnded, showChristmas]);

  // ── Session count & Feature notifications ──────────────────────────────────
  const [sessionCount, setSessionCount] = useState(0);
  useEffect(() => {
    if (!address) return;
    const key = `session_count_${address}`;
    const stored = getUserStorage(address, key);
    const count = parseInt(stored || "0", 10);
    setSessionCount(count);
  }, [address]);

  // Track when a new game starts to increment session count
  const prevPhaseRef = useRef(phase);
  useEffect(() => {
    // Counts Play Again ("done" → "starting") too, not only a fresh board.
    if (isNewGameStart(prevPhaseRef.current, phase) && address) {
      const key = `session_count_${address}`;
      setSessionCount((prev) => {
        const newCount = prev + 1;
        setUserStorage(address, key, newCount.toString());
        return newCount;
      });
    }
    prevPhaseRef.current = phase;
  }, [phase, address]);

  // Feature notifications
  const isGameActive = !!(view === "game" && state && !state.over && !state.won);
  const { activeNotifications, dismissNotification } = useFeatureNotifications(
    address,
    sessionCount,
    state?.moveCount ?? 0,
    isGameActive,
    identityStatus === "verified",
    username
  );

  // Don't show notifications if a modal is open (modals block gameplay)
  const hasOpenModal = showHowToPlay || showUsernameModal || isFundingWallet || (view === "game" && gameEnded && !isVerifiedForSubmission);
  const visibleNotifications = hasOpenModal ? [] : activeNotifications;

  // ── Between-games pop-ups, same on mobile and desktop ─────────────────────
  // Unverified: "Get verified" once per visit. Verified: vote, then Telegram.
  // One at a time, 4s after the player is between games with nothing else open.
  const [prompt, setPrompt] = useState<"verify" | "telegram" | null>(null);
  const verifyShownRef = useRef(false);
  const [promptTick, setPromptTick] = useState(0);
  const anyPromptOpen = prompt !== null || voteOpen || verifyRequired !== null;
  useEffect(() => {
    if (!address || hasOpenModal || isGameActive || anyPromptOpen) return;
    const t = setTimeout(() => {
      const verified = isVerifiedForSubmission;
      const unsettled = identityStatus === "loading" || identityStatus === "pending" || identityStatus === "no-wallet";
      // Verified players: try the vote first; it reports whether it was due (and shows itself).
      if (!unsettled && verified && triggerVotingReminder()) return;
      const next = nextPrompt({
        verified,
        verificationUnsettled: unsettled,
        verifyShownThisVisit: verifyShownRef.current,
        voteDue: false, // handled just above
        telegramDue: isTelegramDue(address),
      });
      if (next === "verify") { verifyShownRef.current = true; setPrompt("verify"); }
      else if (next === "telegram") { markTelegramShown(address); setPrompt("telegram"); }
    }, 4000);
    return () => clearTimeout(t);
  }, [address, hasOpenModal, isGameActive, anyPromptOpen, isVerifiedForSubmission, identityStatus, triggerVotingReminder, promptTick]);
  const closePrompt = () => { setPrompt(null); setPromptTick((n) => n + 1); };

  // Non-modal notifications: the Telegram invite and the feature notices become toasts in the queue.
  // Each toast shows once; its actions do what the old pop-up's buttons did.
  useEffect(() => {
    if (prompt !== "telegram" || !address) return;
    showToast(
      <><strong>Join the BlockSlide Telegram.</strong> Get bounty announcements, winners, new shop items and help from the team and other players.</>,
      "info",
      undefined,
      [
        { label: "Join Telegram", onClick: () => { window.open(TELEGRAM_URL, "_blank", "noopener,noreferrer"); markTelegramJoined(address); } },
        { label: "Not this week", onClick: () => dismissTelegramForWeek(address) },
      ],
    );
    closePrompt();
  }, [prompt, address, showToast, markTelegramJoined, dismissTelegramForWeek]); // eslint-disable-line react-hooks/exhaustive-deps

  const shownNotifRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const n of visibleNotifications) {
      if (shownNotifRef.current.has(n.id)) continue;
      shownNotifRef.current.add(n.id);
      const toast = featureToast(n, () => router.push("/?tab=shop"));
      showToast(toast.message, toast.type, undefined, toast.actions);
      dismissNotification(n.id);
    }
  }, [visibleNotifications, showToast, dismissNotification, router]);

  // Auth gate — 3-state, to avoid a login loop. The two signals are independent
  // (see MagicBridge): `isConnected` is the SDK's auth truth; `address` is
  // the wagmi account, which the SDK syncs a tick LATER. If we collapsed this to
  // `!isConnected || !address → LoginScreen`, the address-pending window would
  // render LoginScreen, whose button re-fires login() → infinite loop.
  //   - not connected            → LoginScreen (also covers SDK still booting:
  //                                 LoginScreen shows its own "Getting ready…")
  //   - connected, address pending → FinishingSignIn (spinner, never the login
  //                                 button — so nothing can re-trigger login)
  //   - connected + address       → the app
  if (!isConnected) {
    return <SignInModal />;
  }
  if (!address) {
    return <FinishingSignIn />;
  }

  return (
    <>
      {showHowToPlay && (
        <HowToPlay
          onClose={closeHowToPlay}
          onStart={() => { closeHowToPlay(); router.replace("/?tab=game", { scroll: false }); }}
        />
      )}
      {isFundingWallet && (
        <div
          className="htp-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Setting up wallet"
        >
          <div className="htp-modal">
            <p className="htp-label"><BoltIcon size={14} className="htp-label__icon" /> Setting up</p>
            <h2 className="username-modal__title">Preparing your wallet</h2>
            <p className="username-modal__desc">
              We're auto-funding your new wallet with a small amount of CELO for gas so you can save your username and play right away.
            </p>
            <div className="setup-spinner-container">
              <span className="spinner" aria-hidden="true" />
              <p className="setup-spinner-text">This usually takes a few seconds…</p>
            </div>
          </div>
        </div>
      )}
      {showUsernameModal && (
        <UsernameModal
          onClose={() => {
            setUsernameModalDismissed(true);
            if (address) setUserStorage(address, DISMISSED_KEY, "true");
          }}
        />
      )}

      <main className="main">
        {/* Shown after a game ends when this wallet can't submit a score on-chain:
            either genuinely unverified, or verified under a different wallet
            (identityStatus alone can't tell these apart — see isVerifiedForSubmission). */}
        {view === "game" && gameEnded && !isVerifiedForSubmission && (
          <IdentityGate
            status={identityStatus}
            canSubmit={isVerifiedForSubmission}
            onRefresh={refetchIdentity}
            onStarted={markIdentityPending}
          />
        )}

        {/* Unverified players: how many free games are left before verification is required. */}
        {view === "game" && !gameEnded && gate.kind === "free" && (
          <p className="verify-gate__hint" role="status">
            {gate.remaining} free game{gate.remaining === 1 ? "" : "s"} left. Verify with GoodDollar to keep playing after that.
          </p>
        )}

        {/* Wrong-chain only — this actually blocks onchain play */}
        {isWrongChain && (
          <Notice
            tone="warning"
            className="chain-banner"
            role="alert"
            actions={
              <button
                className="btn btn--sm btn--primary"
                onClick={switchToTargetChain}
                disabled={isSwitchPending}
              >
                {isSwitchPending ? "Switching…" : "Switch"}
              </button>
            }
          >
            <span>Wrong network — switch to Celo to submit scores on-chain.</span>
          </Notice>
        )}

        {/* ── Home screen ───────────────────────────────────────────────── */}
        {view === "home" && (
          <Home
            onPlay={() => router.replace("/?tab=game", { scroll: false })}
            onLeaderboard={() => router.replace("/?tab=leaderboard", { scroll: false })}
          />
        )}

        {gameFeelV2 && <ChristmasPip show={popupDue({ christmasDue: !!(showChristmas && christmasArmed && !gameEnded), sheetOpen: !!gameEnded && !!state && !!sheetStage && !sheetCollapsed, journeyOpen })} day={christmasDayKey} />}
        {gameFeelV2 && <FeedbackPip show={feedbackPopupDue({ feedbackDue: !!(gameEnded && state), christmasShowing: popupDue({ christmasDue: !!(showChristmas && christmasArmed && !gameEnded), sheetOpen: !!gameEnded && !!state && !!sheetStage && !sheetCollapsed, journeyOpen }), sheetOpen: !!gameEnded && !!state && !!sheetStage && !sheetCollapsed, journeyOpen })} address={address} verified={!!isVerifiedForSubmission} />}

        {/* ── Play screen ───────────────────────────────────────────────── */}
        {view === "game" && (
          <div className="play-layout">
            <div className="play-layout__main">
              {CHALLENGES_ENABLED && challenge && challengeClosed !== challenge.id && (
                <ChallengeBanner
                  c={challenge}
                  names={challengeData?.names ?? {}}
                  me={address}
                  onChallengeBoard={challengePlay.onChallengeBoard}
                  acceptState={challengePlay.acceptState}
                  acceptMessage={challengePlay.acceptMessage}
                  starting={phase === "starting"}
                  onPlay={playChallenge}
                  // While the challenge game is unfinished, the banner stays: closing it can't drop the result.
                  onClose={challengePlay.onChallengeBoard && !challenge.result && canPlay(challenge, address) ? undefined : closeChallenge}
                />
              )}
              <RunStatsBar state={state} elapsedMs={elapsedMs} />
              {runLive && expiry?.showHeader && <SessionLeftChip secondsLeft={expiry.secondsLeft} />}
              {runLive && expiry?.showBanner && !expiry.expired && (
                <SessionExpiryBanner secondsLeft={expiry.secondsLeft} onSave={saveNow} busy={isPending} />
              )}
              {expiry?.expired && <SessionExpiredNotice onNewGame={newOrdinaryGame} />}
              {gameFeelV2 && feelAddress && <DailyChip address={feelAddress} verified={isVerifiedForSubmission} onOpenJourney={() => setJourneyOpen(true)} />}
              {gameFeelV2 && (
                <div className="feel-journey-link">
                  <button type="button" className="btn btn--xs" onClick={() => setJourneyOpen(true)}>Your journey</button>
                </div>
              )}
              {restorePillVisible && state && (
                <UnsavedRunPill score={state.score} onOpen={() => { setRestoreOpenSeed(seed); setSheetCollapsed(false); }} />
              )}
              {expiredNote && (
                <Notice tone="info" onDismiss={() => setExpiredNote(false)}>
                  Your last game couldn&apos;t be saved; games must be saved within 2 hours.
                </Notice>
              )}
              <div className="card board-card">
                <div className="board-wrapper" ref={boardWrapperRef}>
                  {gameFeelV2 && <ScoreGain score={state?.score ?? 0} />}
                  {state ? (
                    <>
                      <Board state={state} lastDirection={lastDirection} />
                      {gameEnded && (
                        <div className="game-overlay">
                          <div className="game-overlay__content">
                            <p className="game-overlay__title">
                              {state.won ? <><TrophyIcon size={22} className="game-overlay__icon" /> You reached 2048!</> : "Game Over"}
                            </p>
                            <p className="game-overlay__score">Score: {state.score.toLocaleString()}</p>
                          </div>
                        </div>
                      )}
                    </>
                  ) : isInitialized ? (
                    <div className="board board--empty">
                      <div className="board-placeholder">
                        {stuckActive ? (
                          sessionExpired ? (
                            <>
                              <p>Previous session expired</p>
                              <p className="board-placeholder__sub">Hit New Game — it will clear automatically.</p>
                            </>
                          ) : (
                            <>
                              <p>Session active on-chain</p>
                              <SessionCountdown expiresAt={sessionExpiresAt!} />
                              <p className="board-placeholder__sub">
                                Game state was lost (page refresh?).{" "}
                                <button
                                  className="btn btn--xs"
                                  onClick={() => { clearGame(); startNewGame(); }}
                                  style={{ marginTop: "0.5rem" }}
                                >
                                  Play locally (off-chain)
                                </button>
                              </p>
                            </>
                          )
                        ) : (
                          <>
                            <p>Ready to slide?</p>
                            <p className="board-placeholder__sub">Hit New Game to start</p>
                          </>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
                {state && <ComboMeter currentCombo={state.currentCombo} maxCombo={state.maxCombo} />}
                {error && (
                  <div className="error-banner" role="alert">
                    {error}
                    {sessionStuck && sessionExpiresAt && !sessionExpired && (
                      <SessionCountdown expiresAt={sessionExpiresAt} />
                    )}
                  </div>
                )}
                <GameControls {...controlProps} reminderOpen={reminderOpen} onGetMore={getMore} onSaveAndNew={saveAndNew} onEndAndSave={saveNow} part="board" />
                {reminderOpen && openReminder && openReminder.kind !== "tight-board" && (
                  <UndoReminderModal
                    kind={openReminder.kind}
                    credits={undosLeft ?? 0n}
                    price={undoPrice}
                    busy={undoPending}
                    pendingCharges={pendingCharges}
                    onRewind={() => void handleRewind()}
                    onGetUndo={() => { closeReminder(); router.push("/?tab=shop&category=power-ups&from=game"); }}
                    onEndGame={closeReminder}
                  />
                )}
              </div>
                          </div>
            <aside className="play-layout__side">
              <LiveStanding state={state} active={phase === "active" && !!state && !gameEnded} />
              {!(gameFeelV2 && gameEnded) && (
              <SubmitScoreCard state={state} ended={!!gameEnded}>
                <GameControls {...controlProps} part="submit" />
                {!(controlPhase === "active" && gameEnded) && controlPhase !== "submitting" && controlPhase !== "finalizing" && (
                  <button className="btn btn--primary btn--block" disabled>Submit Run</button>
                )}
                {CHALLENGES_ENABLED && phase === "done" && lastSubmit && <ChallengeShareCard gameTx={lastSubmit.txHash} score={lastSubmit.score} />}
              </SubmitScoreCard>
              )}
            </aside>
            <div className="play-layout__wide">
              <PodiumTeaser onViewAll={() => router.replace("/?tab=leaderboard", { scroll: false })} />
            </div>
            {gameFeelV2 && gameEnded && state && sheetStage && !reminderOpen && sheetCollapsed && (
              <button
                type="button"
                className="gos-pill"
                onClick={() => setSheetCollapsed(false)}
                aria-label={`Open game result: score ${state.score}`}
              >
                <span>Score {state.score.toLocaleString()} · {dailyView && capReached(dailyView) ? capTitle(dailyView.rewardsPerPlayer) : `${Math.min(gamesAtEnd.current ?? dailyView?.gamesToday ?? 0, dailyView?.gamesPerReward ?? 7)}/${dailyView?.gamesPerReward ?? 7}`}</span>
                {(sheetStage === "ready" || sheetStage === "rejected" || sheetStage === "error") && (
                  <span className="gos-pill__unsaved">Unsaved game · Save it</span>
                )}
              </button>
            )}
            {gameFeelV2 && gameEnded && state && sheetStage && !reminderOpen && !sheetCollapsed && (
              <GameOverSheet
                onClose={() => setSheetCollapsed(true)}
                claim={{ status: claimer.status, error: claimer.error, code: claimer.errorCode, verify: claimer.verify, claimed: claimer.claimed }}
                claimLabel={`Claim ${claimable && claimable.count > 0n ? Number(claimable.amount / 10n ** 18n) : (dailyView?.rewardG ?? 25)} G$`}
                onClaimNow={() => { if (feelAddress) void claimer.claim(feelAddress).then(refetchClaimable); }}
                onVerifyClaim={() => void startVerification()}
                stage={sheetStage}
                score={celeb ? celeb.run.score : state.score}
                highestTile={celeb ? celeb.run.highestTile : state.highestTile}
                newBest={isNewBest(state.score, startBest)}
                isEmail={authType === "magic"}
                hint={sheetHint}
                verified={isVerifiedForSubmission}
                daily={dailyView ? { done: dailyView.cycleGames, of: dailyView.gamesPerReward, rewardG: dailyView.rewardG, rewardsLeft: dailyView.rewardsLeft, rewardsPerPlayer: dailyView.rewardsPerPlayer } : null}
                error={error}
                issue={issue}
                onReport={reportProblem}
                streak={streakInfo}
                celebration={celeb && celebProgress ? { line: celeb.line, progress: celebProgress, tierBest: celeb.tierBest, tier: celeb.tier } : null}
                onSubmit={handleSubmit}
                onPlayAgain={newOrdinaryGame}
                onJourney={() => { setSheetCollapsed(true); setJourneyOpen(true); }}
              >
                {CHALLENGES_ENABLED && phase === "done" && lastSubmit && <ChallengeShareCard gameTx={lastSubmit.txHash} score={lastSubmit.score} />}
              </GameOverSheet>
            )}
            <SubmitDebugPanel />
            {gameFeelV2 && journeyOpen && (
              <JourneyMap daily={dailyView} today={todayGames} totals={journeyTotals} verified={isVerifiedForSubmission} onClose={() => setJourneyOpen(false)} onPlay={playFromJourney} />
            )}
          </div>
        )}

        {/* ── Leaderboard screen ────────────────────────────────────────── */}
        {view === "leaderboard" && (
          <div className="page">
            <header className="page__hero">
              <h1 className="page__title">Leaderboard</h1>
              <p className="page__lede">The arena of high-speed sliding. Compete with sliding masters globally.</p>
            </header>
            <div className="lb-layout">
              <div className="lb-layout__main">
                <div className="seg-tabs" role="tablist" aria-label="Leaderboard period">
                  <button className="seg-tabs__tab" role="tab" aria-selected="false" disabled title="Daily rankings aren't available yet">Daily</button>
                  <button className="seg-tabs__tab" role="tab" aria-selected="false" disabled title="Weekly rankings aren't available yet">Weekly</button>
                  <button className="seg-tabs__tab seg-tabs__tab--active" role="tab" aria-selected="true">All Time</button>
                </div>
                <p className="lb-layout__note">Ranked by total XP. Daily and weekly rankings aren&apos;t available yet.</p>
                <Leaderboard />
              </div>
              <aside className="lb-layout__side">
                <YourStats />
                <ReadyToClimb onPlay={() => router.replace("/?tab=game", { scroll: false })} />
                <UsernameEditor />
              </aside>
            </div>
          </div>
        )}

        {/* ── Shop screen ───────────────────────────────────────────────── */}
        {view === "shop" && (
          <div className="page">
            <Shop />
          </div>
        )}
      </main>

      {/* Feature Notifications — render active notifications */}
      {verifyRequired && (
        <VerifyPromptModal
          required={verifyRequired}
          verifiedElsewhere={identityStatus === "verified"}
          onClose={() => setVerifyRequired(null)}
          onStarted={() => { markIdentityPending(); setVerifyRequired(null); }}
        />
      )}
      {prompt === "verify" && (
        <VerifyPromptModal verifiedElsewhere={identityStatus === "verified"} onClose={closePrompt} onStarted={() => { markIdentityPending(); closePrompt(); }} />
      )}
    </>
  );
}

/** What a feature notice says and what its actions do, as a toast. Undo and cosmetics open the Shop. */
function featureToast(
  n: { type: "undoStep" | "cosmetics" | "flowStateVoting" | "bountyWinner"; placement?: number; week?: number; prizeAmount?: number },
  openShop: () => void,
): { message: ReactNode; type: "info" | "success"; actions: { label: string; onClick: () => void }[] } {
  const shop = [{ label: "Open the Shop", onClick: openShop }];
  switch (n.type) {
    case "undoStep":
      return {
        message: <><strong>Undo Step.</strong> Made a mistake? Buy Undo Step credits in the Shop, then tap Undo under the board to take back your last move. Each undo uses one credit.</>,
        type: "info",
        actions: shop,
      };
    case "cosmetics":
      return {
        message: <><strong>Customize your look.</strong> Personalize your game with tile skins, avatars, leaderboard flair and more from the Shop.</>,
        type: "info",
        actions: shop,
      };
    case "flowStateVoting":
      return {
        message: <>Support BlockSlide by voting on Flow States. Verified players can vote to help BlockSlide thrive.</>,
        type: "info",
        actions: [{ label: "Vote", onClick: () => window.open("https://flowstate.network/flow-councils/42220/0x889e0aadaa3f8b28a794ef70da147827c620a590", "_blank", "noopener,noreferrer") }],
      };
    case "bountyWinner":
      return {
        message: <><strong>Bounty winner!</strong> Congrats! You placed #{n.placement} in the Week {n.week} Bounty and won ${n.prizeAmount}. Check Telegram or DM us to claim your reward.</>,
        type: "success",
        actions: [],
      };
  }
}

function SessionCountdown({ expiresAt }: { expiresAt: number }) {
  const [secsLeft, setSecsLeft] = useState(() =>
    Math.max(0, Math.ceil(expiresAt - Date.now() / 1000))
  );

  useEffect(() => {
    const id = setInterval(() => {
      const left = Math.max(0, Math.ceil(expiresAt - Date.now() / 1000));
      setSecsLeft(left);
    }, 1000);
    return () => clearInterval(id);
  }, [expiresAt]);

  const m = Math.floor(secsLeft / 60);
  const s = secsLeft % 60;

  return (
    <p className="board-placeholder__sub">
      Expires in {m}:{String(s).padStart(2, "0")} — you can start a new game after.
    </p>
  );
}

// Shown when auth reports connected but the wagmi address hasn't synced yet.
// Critically this renders a spinner, NOT the login button — so nothing here can
// re-trigger connect() and spin up a login loop. If the address still hasn't
// arrived after a few seconds the sync has genuinely stalled, so we surface a
// clean sign-out rather than trapping the user on a spinner forever.
function FinishingSignIn() {
  const { logout } = useAuth();
  const [showEscape, setShowEscape] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setShowEscape(true), 6000);
    return () => clearTimeout(t);
  }, []);

  return (
    <div className="login-screen">
      <div className="login-container">
        <div className="login-header">
          <h1 className="login-title">BlockSlide</h1>
          <p className="login-subtitle">Finishing sign-in…</p>
        </div>
        <div className="login-options">
          <span className="spinner" aria-hidden="true" />
        </div>
        {showEscape && (
          <div className="login-footer">
            <p className="login-disclaimer">Taking longer than expected.</p>
            <button className="btn btn--xs" onClick={() => logout()}>
              Sign out and try again
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
