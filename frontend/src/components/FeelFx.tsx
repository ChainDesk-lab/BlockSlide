import type { CSSProperties } from "react";
import { CoinIcon, ChainIcon, FlameIcon, MoonIcon, ShieldIcon, SparkleIcon, TargetIcon, TrophyIcon, WalletIcon, RefreshIcon, GiftIcon } from "./icons";
import type { Line, ProgressCopy } from "../lib/celebration";

const TILE_VARS = ["--t4", "--t8", "--t16", "--t32", "--t64", "--t128", "--t256", "--t512", "--t1024", "--t2048"];

/** Coins fly out from the centre once, then fade. CSS only; off under reduced motion. */
export function CoinBurst({ count = 8 }: { count?: number }) {
  return (
    <span className="fx-burst" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => {
        const a = (i / count) * Math.PI * 2;
        const style = {
          "--dx": `${Math.round(Math.cos(a) * 58)}px`,
          "--dy": `${Math.round(Math.sin(a) * 40 - 14)}px`,
          "--delay": `${i * 25}ms`,
        } as CSSProperties;
        return <span key={i} className="fx-coin" style={style}><CoinIcon size={14} /></span>;
      })}
    </span>
  );
}

/** Small rounded tiles in the board's own colours, scattered once. */
export function TileConfetti({ count = 12 }: { count?: number }) {
  return (
    <span className="fx-confetti" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => {
        const a = (i / count) * Math.PI * 2 + 0.3;
        const style = {
          "--dx": `${Math.round(Math.cos(a) * (70 + (i % 3) * 14))}px`,
          "--dy": `${Math.round(Math.sin(a) * (50 + (i % 4) * 8) - 10)}px`,
          "--rot": `${(i * 47) % 360}deg`,
          "--delay": `${(i % 4) * 30}ms`,
          background: `var(${TILE_VARS[i % TILE_VARS.length]})`,
        } as CSSProperties;
        return <span key={i} className="fx-tile" style={style} />;
      })}
    </span>
  );
}

/** Seven segments; the filled ones light up in turn. */
export function SegmentBar({ filled, total }: { filled: number; total: number }) {
  return (
    <div className="seg-bar" role="img" aria-label={`${filled} of ${total} games toward the reward`}>
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={`seg-bar__seg ${i < filled ? "seg-bar__seg--on" : ""} ${i === total - 1 ? "seg-bar__seg--reward" : ""}`}
          style={{ "--delay": `${i * 60}ms` } as CSSProperties}
        />
      ))}
    </div>
  );
}

export function LineIcon({ name, size = 18 }: { name: Line["icon"] | ProgressCopy["icon"] | "wallet" | "refresh" | "gift" | "chain"; size?: number }) {
  switch (name) {
    case "flame": return <FlameIcon size={size} />;
    case "trophy": return <TrophyIcon size={size} />;
    case "sparkle": return <SparkleIcon size={size} />;
    case "target": return <TargetIcon size={size} />;
    case "coin": return <CoinIcon size={size} />;
    case "moon": return <MoonIcon size={size} />;
    case "shield": return <ShieldIcon size={size} />;
    case "wallet": return <WalletIcon size={size} />;
    case "refresh": return <RefreshIcon size={size} />;
    case "gift": return <GiftIcon size={size} />;
    case "chain": return <ChainIcon size={size} />;
  }
}
