import type { PipMood } from "../lib/gameFeel";
import { PIP_ART } from "./pipArt";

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

/**
 * Pip, the BlockSlide mascot. Decorative: the text next to it says what happened.
 * The mood artwork is inline SVG, so the wings, eyes and crest can animate (game-feel.css). A custom artwork
 * (src, e.g. the Christmas Pip) is an <img> and only moves as a whole.
 */
export default function Pip({ mood, size = 120, className, src, action = "idle" }: PipProps) {
  const cls = `pip pip--${mood} pip--${action}${className ? ` ${className}` : ""}`;
  if (src) {
    return <img src={src} alt="" width={size} height={size} className={cls} draggable={false} />;
  }
  return (
    <svg
      className={cls}
      width={size}
      height={size}
      viewBox="0 0 200 200"
      aria-hidden="true"
      focusable="false"
      dangerouslySetInnerHTML={{ __html: PIP_ART[mood] }}
    />
  );
}
