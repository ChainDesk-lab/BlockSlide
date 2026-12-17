import { PIP_SRC, type PipMood } from "../lib/gameFeel";

interface PipProps {
  mood: PipMood;
  /** Rendered size in px. */
  size?: number;
  className?: string;
}

/** Pip, the BlockSlide mascot. Decorative: the text next to it says what happened. */
export default function Pip({ mood, size = 120, className }: PipProps) {
  return (
    <img
      src={PIP_SRC[mood]}
      alt=""
      width={size}
      height={size}
      className={`pip pip--${mood}${className ? ` ${className}` : ""}`}
      draggable={false}
    />
  );
}
