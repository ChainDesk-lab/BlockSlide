import type { Metadata } from "next";
import { parseLinkClaims } from "../../../src/lib/challenges";
import { notFound } from "next/navigation";
import { CHALLENGES_ENABLED } from "../../../src/lib/challengeFlag";
import ChallengeView from "./ChallengeView";

interface PageProps {
  params: { id: string };
  searchParams: { seed?: string | string[]; score?: string | string[] };
}

/**
 * Link previews read the score the link carries, so a chat app's preview needs no database read.
 * The page itself always shows the stored challenge (ChallengeView checks the link against it).
 */
export function generateMetadata({ searchParams }: PageProps): Metadata {
  if (!CHALLENGES_ENABLED) return { title: "BlockSlide", robots: "noindex" };
  const { score } = parseLinkClaims(searchParams);
  const title = score !== null ? `Beat ${score.toLocaleString("en-US")} on BlockSlide` : "A BlockSlide challenge";
  const description = "Same board, same tiles, 48 hours. Can you beat it?";
  return {
    title,
    description,
    openGraph: { title, description, siteName: "BlockSlide", type: "website", images: [{ url: "/android-chrome-512x512.png", width: 512, height: 512, alt: "BlockSlide" }] },
    twitter: { card: "summary", title, description, images: ["/android-chrome-512x512.png"] },
    robots: "noindex",
  };
}

export default function ChallengePage({ params, searchParams }: PageProps) {
  if (!CHALLENGES_ENABLED) notFound();
  return <ChallengeView id={params.id} claims={parseLinkClaims(searchParams)} />;
}
