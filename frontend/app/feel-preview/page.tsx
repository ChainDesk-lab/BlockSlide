// Preview-only: every game-over and celebration state with fixture data, checkable on a phone without a wallet.
// Not served on production (VERCEL_ENV=production) or when NEXT_PUBLIC_GAME_FEEL_V2 is off.
import { notFound } from "next/navigation";
import FeelPreviewClient from "./FeelPreviewClient";
import { isGameFeelV2 } from "../../src/lib/gameFeel";

export default function FeelPreviewPage() {
  if (process.env.VERCEL_ENV === "production" || !isGameFeelV2(process.env.NEXT_PUBLIC_GAME_FEEL_V2)) notFound();
  return <FeelPreviewClient />;
}
