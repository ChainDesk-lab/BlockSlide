// Preview-only: the profile Daily Rewards card and the Today leaderboard with fixture data.
// Not served on production (VERCEL_ENV=production) or when NEXT_PUBLIC_GAME_FEEL_V2 is off.
import { notFound } from "next/navigation";
import CardPreviewClient from "./CardPreviewClient";
import { isGameFeelV2 } from "../../../src/lib/gameFeel";

export default function CardPreviewPage() {
  if (process.env.VERCEL_ENV === "production" || !isGameFeelV2(process.env.NEXT_PUBLIC_GAME_FEEL_V2)) notFound();
  return <CardPreviewClient />;
}
