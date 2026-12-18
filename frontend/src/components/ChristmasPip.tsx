import { useState } from "react";
import Pip from "./Pip";
import { LineIcon, TileConfetti } from "./FeelFx";

const DISMISS_KEY = "blockslide:pip-christmas:dismissed";

interface ChristmasPipProps {
  /** Show the popup at all (the caller checks the date and the feature flag). */
  show: boolean;
  /** The day it was dismissed for, as YYYY-MM-DD in WAT, so it stays hidden for the rest of that day. */
  day: string;
}

/** Christmas Pip popup, 25 Dec WAT only. Enters below the header, so it never covers the sheet's buttons. */
export default function ChristmasPip({ show, day }: ChristmasPipProps) {
  const [dismissed, setDismissed] = useState(() => {
    try { return typeof window !== "undefined" && window.localStorage.getItem(DISMISS_KEY) === day; } catch { return false; }
  });
  if (!show || dismissed) return null;
  const close = () => {
    try { window.localStorage.setItem(DISMISS_KEY, day); } catch { /* storage blocked: it just shows again */ }
    setDismissed(true);
  };
  return (
    <div className="xmas-pip" role="dialog" aria-label="Merry Christmas from Pip">
      <TileConfetti count={10} />
      <div className="xmas-pip__card">
        <Pip mood="cheer" size={84} src="/pip/pip-christmas.svg" />
        <div className="xmas-pip__text">
          <p className="xmas-pip__title"><span className="xmas-pip__gift"><LineIcon name="gift" size={18} /></span> Merry Christmas from Pip!</p>
          <p className="xmas-pip__sub">Play today and merge your way into the holiday bounty.</p>
        </div>
        <div className="xmas-pip__actions">
          <button type="button" className="btn btn--xs" onClick={close}>Later</button>
          <button type="button" className="btn btn--xs btn--primary" onClick={close}>Close</button>
        </div>
      </div>
    </div>
  );
}
