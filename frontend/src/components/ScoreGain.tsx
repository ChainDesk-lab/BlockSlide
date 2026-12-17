import { useEffect, useRef, useState } from "react";

interface ScoreGainProps {
  score: number;
}

interface Gain {
  id: number;
  amount: number;
}

/** "+N" floats up from the board when the score rises. Off under reduced motion. */
export default function ScoreGain({ score }: ScoreGainProps) {
  const [gains, setGains] = useState<Gain[]>([]);
  const prev = useRef(score);
  const nextId = useRef(0);

  useEffect(() => {
    const delta = score - prev.current;
    prev.current = score;
    if (delta <= 0) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const id = ++nextId.current;
    setGains((g) => [...g, { id, amount: delta }]);
    const t = setTimeout(() => setGains((g) => g.filter((x) => x.id !== id)), 900);
    return () => clearTimeout(t);
  }, [score]);

  return (
    <div className="score-gain-layer" aria-hidden="true">
      {gains.map((g) => (
        <span key={g.id} className="score-gain">+{g.amount.toLocaleString("en-US")}</span>
      ))}
    </div>
  );
}
