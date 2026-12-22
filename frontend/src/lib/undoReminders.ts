/**
 * Pip reminders about Undo (only when Undo is on). Pure rules, so they can be tested without the board.
 *
 *  - out-of-moves-credits: the game is over and a Rewind is on offer: offer Rewind before the game-over modal.
 *  - out-of-moves-no-credits: the game is over and the player holds none: offer Get Undo (the Shop) once.
 *  - tight-board: 1 or 2 empty cells and credits in hand: a small hint above the board, not a popup.
 *
 * Each reminder shows at most once per game. The caller records that; these rules only say what applies.
 */
import { REWIND_CREDIT_COST } from "../config/rewind";
import type { GameState } from "./gameLogic";

export type UndoReminderKind = "out-of-moves-credits" | "out-of-moves-no-credits" | "out-of-moves-short" | "tight-board";

export function emptyCellCount(board: readonly number[]): number {
  let n = 0;
  for (const v of board) if (v === 0) n++;
  return n;
}

export function undoReminderKind(i: {
  enabled: boolean;
  state: GameState | null;
  sessionExpired: boolean;
  stuckActive: boolean;
  /** Credits the player holds; null while the balance is still loading. */
  credits: bigint | null;
  /** A Rewind is on offer for this game (see lib/rewind.ts). */
  rewindOffer: boolean;
  /** A Rewind was already used this game. */
  rewindUsed?: boolean;
}): UndoReminderKind | null {
  if (!i.enabled || !i.state || i.sessionExpired || i.stuckActive || i.credits === null) return null;
  if (i.state.won) return null;
  if (i.state.over) {
    if (i.rewindOffer) return "out-of-moves-credits";
    // Not enough credits for a Rewind (and none used yet): say how many more to get.
    if (!i.rewindUsed && i.credits < BigInt(REWIND_CREDIT_COST)) return "out-of-moves-short";
    return i.credits === 0n ? "out-of-moves-no-credits" : null;
  }
  if (i.credits > 0n) {
    const empty = emptyCellCount(i.state.board);
    if (empty >= 1 && empty <= 2) return "tight-board";
  }
  return null;
}

export function tightBoardText(credits: bigint): string {
  const n = Number(credits);
  return `Tight board! You have ${n} Undo${n === 1 ? "" : "s"} if you need them`;
}

/** The Undo price in G$ from the chain, or null while unknown (the copy then names no price). */
export function undoPriceText(wei: bigint | undefined): string | null {
  if (wei === undefined) return null;
  return `${Math.round(Number(wei) / 1e18).toLocaleString("en-US")} G$`;
}
