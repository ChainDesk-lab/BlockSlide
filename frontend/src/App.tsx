"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useAuth } from "./auth/AuthContext";
import { getDeviceStorage, setDeviceStorage, getUserStorage, setUserStorage } from "./lib/unifiedStorage";
import { migrateStorageKeys } from "./lib/storageMigration";
import Board from "./components/Board";
import GameControls from "./components/GameControls";
import Home from "./components/Home";
import HowToPlay from "./components/HowToPlay";
import IdentityGate from "./components/IdentityGate";
import Leaderboard from "./components/Leaderboard";
import SignInModal from "./components/SignInModal";
import Shop from "./components/Shop";
import { ComboMeter, LiveStanding, PodiumTeaser, ReadyToClimb, RunStatsBar, SubmitScoreCard, YourStats, useRunTimer } from "./components/PlayPanels";
import DailyRewardProgress from "./components/DailyRewardProgress";
import UsernameEditor from "./components/UsernameEditor";
import UsernameModal from "./components/UsernameModal";
import FeatureNotification from "./components/FeatureNotification";
import Notice from "./components/Notice";
import { BoltIcon, TrophyIcon } from "./components/icons";
import { useGame } from "./hooks/useGame";
import { useGameSession } from "./hooks/useGameSession";
import { useIdentity } from "./hooks/useIdentity";
import { useUsername } from "./hooks/useUsername";
import { usePlayerRegistration } from "./hooks/usePlayerRegistration";
import { useUndoCredits } from "./hooks/useUndoCredits";
import { useUndoAvailability } from "./hooks/useUndoAvailability";
import { usableUndoCredits } from "./lib/undoAvailability";
import { useFeatureNotifications } from "./hooks/useFeatureNotifications";
import { useFlowstateVotingContext } from "./contexts/FlowstateVotingContext";
import { VerifyPromptModal, TelegramPromptModal } from "./components/PromptModals";
import { useGamesStarted } from "./hooks/useGamesStarted";
import { useChallenge, useChallengePlay, readActiveChallenge, writeActiveChallenge, type ActiveChallenge } from "./hooks/useChallenges";
import { ChallengeBanner, ChallengeShareCard, canPlay } from "./components/Challenges";
import { ID_RE } from "./lib/challenges";
import { verificationGate, recordGameStarted, FREE_UNVERIFIED_GAMES } from "./lib/verificationGate";
import { nextPrompt, isTelegramDue, markTelegramShown, markTelegramJoined, dismissTelegramForWeek, isNewGameStart } from "./lib/promptSequence";
import { sounds } from "./lib/sounds";
import ResultsV2 from "./components/ResultsV2";
import JourneyMap from "./components/JourneyMap";
import { EMPTY_PROGRESS, isGameFeelV2, pickResultMood, readProgress, recordGame, writeProgress, type GameFeelProgress, type PipMood } from "./lib/gameFeel";
import { christmasDay, pipDayFor } from "./lib/dailyReward";
import { useDailyProgress, useStreak, useSubmitReward } from "./hooks/useDailyRewards";
import ScoreGain from "./components/ScoreGain";
import ChristmasPip from "./components/ChristmasPip";
import PipPopup, { type PipPop } from "./components/PipPopup";
import { pipMessage, type PipMessage } from "./lib/pipMessages";

type View = "home" | "game" | "leaderboard" | "shop";

export default function App() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { address, isConnected, isFundingWallet } = useAuth();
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
  const { state, seed, startNewGame, clearGame, isInitialized, lastDirection, canUndo, undoLastMove, undosUsed } = useGame(address, view === "game", boardWrapperRef);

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
    startSession,
    submitScore,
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
  // Like an XP boost: taking a move back is instant and local, and this game's tally is deducted
  // with the score (submitScoreWithUndos). Available only when the operator switch is on AND the
  // live contract supports undo-at-submit (lib/undoAvailability). The app never calls consumeUndo.
  const { undoCredits, refetchUndoCredits } = useUndoCredits(address as `0x${string}` | undefined);
  const undo = useUndoAvailability();
  const undosLeft = usableUndoCredits(undoCredits, undosUsed);
  const handleUndo = () => {
    if (!undo.available || !canUndo || undosLeft === null || undosLeft <= 0n) return;
    if (undoLastMove({ countCredit: true })) sounds.slide();
  };
  // Credits change on-chain when a score is submitted with undos.
  useEffect(() => {
    const onSubmitted = () => refetchUndoCredits();
    window.addEventListener("scoreSubmitted", onSubmitted);
    return () => window.removeEventListener("scoreSubmitted", onSubmitted);
  }, [refetchUndoCredits]);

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
  const paramChallengeId = challengeParam && ID_RE.test(challengeParam) ? challengeParam : null;
  const [activeChallenge, setActiveChallenge] = useState<ActiveChallenge | null>(null);
  useEffect(() => { setActiveChallenge(readActiveChallenge(address)); }, [address]);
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
  const [lastSubmit, setLastSubmit] = useState<{ txHash: `0x${string}`; score: number } | null>(null);
  const scoreRef = useRef(0);
  scoreRef.current = state?.score ?? 0;
  useEffect(() => {
    const onSubmitted = (e: Event) => {
      const txHash = (e as CustomEvent<{ txHash?: `0x${string}` }>).detail?.txHash;
      if (txHash) setLastSubmit({ txHash, score: scoreRef.current });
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
    startSession((newSeed) => {
      console.log(`[App] Callback received newSeed=${newSeed ? newSeed.slice(0, 10) + "..." : "null"}`);
      // Count the game on this device too, so the gate also sees games that are never submitted.
      // Keyed by seed, so resuming a session that's already counted doesn't count it again.
      if (gated && address) recordGameStarted(address, newSeed);
      clearGame();
      startNewGame(newSeed);
      console.log(`[App] startNewGame completed, seed hook should now have: ${newSeed ? newSeed.slice(0, 10) + "..." : "null"}`);
    }, challengeSeed ? { seed: challengeSeed } : undefined);
  };

  const handleSubmit = () => {
    if (!state) return; // no finished game to submit: the button isn't shown then
    console.log(`[App] handleSubmit with seed=${seed ? seed.slice(0, 10) + "..." : "missing"}`);
    // The undos used in this game are passed on with the availability flag; the hook refuses to submit when
    // undos were taken but undo-at-submit is not available (undoClaimBlocker). The contract rejects a claim
    // above the player's credits and records nothing. A missing seed is reported by the hook (submitScoreOnce).
    submitScore(state, (seed as `0x${string}` | null) ?? null, undosUsed, undo.available);
  };

  // Auto-clear stale error messages when the session expires so the user
  // isn't stuck seeing "Your session expired" with no way to dismiss it.
  useEffect(() => {
    if (sessionExpired) reset();
  }, [sessionExpired, reset]);

  const gameEnded = state && (state.over || state.won);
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
  const controlProps = {
    state, phase: controlPhase, isPending, isWrongChain, identityStatus, canSubmitScore: isVerifiedForSubmission,
    onNewGame: newOrdinaryGame, onSubmit: handleSubmit, undoAvailable: undo.available, undoCredits: undosLeft, canUndo,
    onUndo: handleUndo,
  } as const;

  // ── Game feel v2 (NEXT_PUBLIC_GAME_FEEL_V2): results card, local progress, journey map ──
  // Reads and records only; the submit path above is unchanged.
  const gameFeelV2 = isGameFeelV2(process.env.NEXT_PUBLIC_GAME_FEEL_V2);
  const [feelProgress, setFeelProgress] = useState<GameFeelProgress>(EMPTY_PROGRESS);
  const [feelResult, setFeelResult] = useState<{ newBest: boolean; prevBestScore: number; mood: PipMood } | null>(null);
  const [journeyOpen, setJourneyOpen] = useState(false);
  useEffect(() => { setFeelProgress(readProgress()); }, []);
  const feelScore = state?.score, feelMoves = state?.moveCount, feelTile = state?.highestTile, feelWon = !!state?.won;
  useEffect(() => {
    if (!gameFeelV2) return;
    if (!gameEnded || feelScore === undefined || feelMoves === undefined || feelTile === undefined) {
      setFeelResult(null);
      return;
    }
    const rec = recordGame(readProgress(), { score: feelScore, highestTile: feelTile, moveCount: feelMoves });
    if (rec.recorded) writeProgress(rec.progress);
    setFeelProgress(rec.progress);
    setFeelResult({
      newBest: rec.newBest,
      prevBestScore: rec.prevBestScore,
      mood: pickResultMood({ won: feelWon, highestTile: feelTile, newBest: rec.newBest }),
    });
  }, [gameFeelV2, gameEnded, feelScore, feelMoves, feelTile, feelWon]);
  const playFromJourney = () => { setJourneyOpen(false); newOrdinaryGame(); };
  // Daily reward, streak and this submit's reward: read from the chain. Off when the flag is off.
  const feelAddress = gameFeelV2 ? (address as `0x${string}` | undefined) : undefined;
  const { daily: dailyView } = useDailyProgress(feelAddress);
  const streakInfo = useStreak(feelAddress);
  const submitted = phase === "done" && !!lastSubmit;
  const submitReward = useSubmitReward(gameFeelV2 && submitted ? lastSubmit!.txHash : null, feelAddress);
  const pipDate = searchParams.get("pipDate");
  const showChristmas = gameFeelV2 && christmasDay(new Date(), pipDate);
  const christmasDayKey = pipDayFor(new Date(), pipDate);

  // Pip's bubble after every finished game, and again when this submit pays the daily reward.
  const [pipPop, setPipPop] = useState<PipPop | null>(null);
  const popCounter = useRef(0);
  const gamesAtEnd = useRef<number | null>(null);
  const showPip = (m: PipMessage) => setPipPop({ ...m, id: ++popCounter.current });
  useEffect(() => {
    if (!gameFeelV2 || !feelResult || !state) return;
    gamesAtEnd.current = dailyView?.gamesToday ?? null;
    if (!dailyView) { showPip({ mood: "focus", text: "Nice one!" }); return; }
    showPip(pipMessage({
      score: state.score, minScore: dailyView.minScore, verified: isVerifiedForSubmission, submitted: false,
      paidG: null, gamesToday: dailyView.gamesToday, gamesPerReward: dailyView.gamesPerReward, rewardG: dailyView.rewardG,
      rewardsLeft: dailyView.rewardsLeft, rewardsPerPlayer: dailyView.rewardsPerPlayer, newBest: feelResult.newBest,
      won: state.won, highestTile: state.highestTile,
    }));
    // Runs once per finished game (feelResult is replaced each time a game ends).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feelResult]);
  const paidG = submitReward.status === "paid" ? submitReward.rewardG : null;
  useEffect(() => {
    if (!gameFeelV2 || paidG === null || !dailyView || !state) return;
    // The chain may not have refreshed yet: count this game on top of the count taken at game end.
    const gamesAfter = (gamesAtEnd.current ?? dailyView.gamesToday - 1) + 1;
    showPip(pipMessage({
      score: state.score, minScore: dailyView.minScore, verified: isVerifiedForSubmission, submitted: true,
      paidG, gamesToday: gamesAfter, gamesPerReward: dailyView.gamesPerReward, rewardG: dailyView.rewardG,
      rewardsLeft: dailyView.rewardsLeft, rewardsPerPlayer: dailyView.rewardsPerPlayer, newBest: feelResult?.newBest ?? false,
      won: state.won, highestTile: state.highestTile,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paidG]);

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

        {gameFeelV2 && <ChristmasPip show={showChristmas} day={christmasDayKey} />}
        {gameFeelV2 && <PipPopup pop={pipPop} />}

        {/* ── Play screen ───────────────────────────────────────────────── */}
        {view === "game" && (
          <div className="play-layout">
            <div className="play-layout__main">
              {challenge && challengeClosed !== challenge.id && (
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
              {gameFeelV2 && (
                <div className="feel-journey-link">
                  <button type="button" className="btn btn--xs" onClick={() => setJourneyOpen(true)}>Your journey</button>
                </div>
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
                <GameControls {...controlProps} part="board" />
              </div>
              {gameFeelV2 && gameEnded && feelResult && state && (
                <ResultsV2
                  score={state.score}
                  highestTile={state.highestTile}
                  maxCombo={state.maxCombo}
                  won={state.won}
                  mood={submitReward.status === "paid" ? "wow" : feelResult.mood}
                  newBest={feelResult.newBest}
                  prevBestScore={feelResult.prevBestScore}
                  saved={submitted}
                  daily={dailyView}
                  streak={streakInfo}
                  verified={isVerifiedForSubmission}
                  reward={submitted ? submitReward : { status: "idle" }}
                  onPlayAgain={newOrdinaryGame}
                  onJourney={() => setJourneyOpen(true)}
                />
              )}
            </div>
            <aside className="play-layout__side">
              <LiveStanding state={state} active={phase === "active" && !!state && !gameEnded} />
              <DailyRewardProgress />
              <SubmitScoreCard state={state} ended={!!gameEnded}>
                <GameControls {...controlProps} part="submit" />
                {!(controlPhase === "active" && gameEnded) && controlPhase !== "submitting" && controlPhase !== "finalizing" && (
                  <button className="btn btn--primary btn--block" disabled>Submit Run</button>
                )}
                {phase === "done" && lastSubmit && <ChallengeShareCard gameTx={lastSubmit.txHash} score={lastSubmit.score} />}
              </SubmitScoreCard>
            </aside>
            <div className="play-layout__wide">
              <PodiumTeaser onViewAll={() => router.replace("/?tab=leaderboard", { scroll: false })} />
            </div>
            {gameFeelV2 && journeyOpen && (
              <JourneyMap daily={dailyView} progress={feelProgress} onClose={() => setJourneyOpen(false)} onPlay={playFromJourney} />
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
      {prompt === "telegram" && address && (
        <TelegramPromptModal
          onJoin={() => { markTelegramJoined(address); closePrompt(); }}
          onClose={closePrompt}
          onDismissWeek={() => { dismissTelegramForWeek(address); closePrompt(); }}
        />
      )}
      {visibleNotifications.map((notif) => (
        <FeatureNotificationRenderer
          key={notif.id}
          type={notif.type}
          onDismiss={() => dismissNotification(notif.id)}
          bountyId={notif.bountyId}
          placement={notif.placement}
          week={notif.week}
          prizeAmount={notif.prizeAmount}
        />
      ))}
    </>
  );
}

/**
 * Renders the appropriate notification content based on type.
 */
function FeatureNotificationRenderer({
  type,
  onDismiss,
  placement,
  week,
  prizeAmount,
}: {
  type: "undoStep" | "cosmetics" | "flowStateVoting" | "bountyWinner";
  onDismiss: () => void;
  bountyId?: string;
  placement?: number;
  week?: number;
  prizeAmount?: number;
}) {
  if (type === "undoStep") {
    return (
      <FeatureNotification
        type="undoStep"
        title="Undo Step"
        message="Made a mistake? Buy Undo Step credits in the shop, then tap Undo under the board to take back your last move. Each undo uses one credit."
        actionLabel="Check it out"
        onAction={() => {
          // Could navigate to shop here if needed
          window.location.hash = "#shop";
        }}
        onDismiss={onDismiss}
      />
    );
  }

  if (type === "cosmetics") {
    return (
      <FeatureNotification
        type="cosmetics"
        title="Customize Your Look"
        message="Did you know? You can personalize your game with cosmetics — tile skins, avatars, leaderboard flair, and more from the shop. Make BlockSlide uniquely yours!"
        actionLabel="Browse cosmetics"
        onAction={() => {
          window.location.hash = "#shop";
        }}
        onDismiss={onDismiss}
      />
    );
  }

  if (type === "flowStateVoting") {
    return (
      <FeatureNotification
        type="flowStateVoting"
        title="Vote for BlockSlide"
        message={
          <>
            Support BlockSlide by voting on{" "}
            <a
              href="https://flowstate.network/flow-councils/42220/0x889e0aadaa3f8b28a794ef70da147827c620a590"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "inherit", textDecoration: "underline" }}
            >
              Flow States
            </a>
            . Your verified account can vote to help BlockSlide thrive! (Verified
            players only.)
          </>
        }
        autoHideDuration={0}
        onDismiss={onDismiss}
      />
    );
  }

  if (type === "bountyWinner") {
    return (
      <FeatureNotification
        type="bountyWinner"
        title="Bounty Winner!"
        message={`Congrats! You placed #${placement} in the Week ${week} Bounty and won $${prizeAmount}. Check Telegram/DM us to claim your reward.`}
        actionLabel="Got it"
        onAction={onDismiss}
        autoHideDuration={0}
        onDismiss={onDismiss}
      />
    );
  }

  return null;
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
