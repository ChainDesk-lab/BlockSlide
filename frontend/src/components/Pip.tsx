import { PIP_SRC, type PipMood } from "../lib/gameFeel";

/**
 * What Pip is doing. Each is a CSS animation of the whole mascot, under 600 ms for the one-off actions, and all
 * are off under prefers-reduced-motion (game-feel.css). "idle" bobs while the sheet is open.
 */
export type PipAction = "idle" | "saving" | "best" | "better" | "lower" | "reward";

interface PipProps {
  mood: PipMood;
  /** Rendered size in px. */
  size?: number;
  className?: string;
  /** A different artwork than the mood's (e.g. the Christmas Pip). */
  src?: string;
  /** The motion to play. Defaults to idle (a gentle bob). */
  action?: PipAction;
}

/** Pip, the BlockSlide mascot. Decorative: the text next to it says what happened. */
export default function Pip({ mood, size = 120, className, src, action = "idle" }: PipProps) {
  return (
    <img
      src={src ?? PIP_SRC[mood]}
      alt=""
      width={size}
      height={size}
      className={`pip pip--${mood} pip--${action}${className ? ` ${className}` : ""}`}
      draggable={false}
    />
  );
}
