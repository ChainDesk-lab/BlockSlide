"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../../../src/auth/AuthContext";
import { useProfileData } from "../../../src/hooks/useProfileData";
import { useUbiContribution } from "../../../src/hooks/useUbiContribution";
import { ubiStat } from "../../../src/lib/ubiProfile";
import { useLeaderboardTop } from "../../../src/hooks/useLeaderboardTop";
import StatCard from "../../../src/components/StatCard";
import UsernameModal from "../../../src/components/UsernameModal";
import { InviteCard, ProfileHeader, ProfileLayout, ProfileStat, RunHistoryCard } from "../../../src/components/ProfilePanels";
import { ChallengesCard } from "../../../src/components/Challenges";
import { CHALLENGES_ENABLED } from "../../../src/lib/challengeFlag";
import { SOLVE_TIME_STAT, countStat, inviteNote, rankStat } from "../../../src/lib/profileState";
import { useInviteCounts, useMyInvitees, useRequestPayout, type InviteCounts } from "../../../src/hooks/useReferrals";
import ReferralRewards from "../../../src/components/ReferralRewards";
import { BadgesCard } from "../../../src/components/BadgesCard";
import DailyRewardsCard from "../../../src/components/DailyRewardsCard";
import XpConversionCard from "../../../src/components/XpConversionCard";
import { XP_CONVERSION_ENABLED } from "../../../src/lib/xpConversion";
import FeedbackCard from "../../../src/components/FeedbackCard";
import { feedbackPreviewRequested } from "../../../src/lib/feedbackPreview";
import XCampaignCard from "../../../src/components/XCampaignCard";
import ProfileRewards from "../../../src/components/ProfileRewards";
import { useBadges } from "../../../src/hooks/useBadges";
import { useGLedger, useLiveGBalance } from "../../../src/hooks/useGLedger";
import { formatG, playerCards } from "../../../src/lib/ledger/display";
import { resolveIdentifier, isAddress } from "../../../src/lib/profileUtils";

const SUBGRAPH_URL = process.env.NEXT_PUBLIC_SUBGRAPH_URL ?? "";
const PRODUCTION_URL = "https://blockslide.app";

export default function ProfileView({ identifier }: { identifier: string }) {
  // Get viewer's current address (safely, using try-catch for context errors)
  let viewerAddress: string | undefined;
  try {
    const auth = useAuth();
    viewerAddress = auth.address;
  } catch {
    viewerAddress = undefined;
  }

  const decodedIdentifier = decodeURIComponent(identifier);

  const [profileAddress, setProfileAddress] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [resolving, setResolving] = useState(true);

  const { player, streak, loading, coreLoading, streakLoading, ubi, error } = useProfileData(profileAddress, SUBGRAPH_URL);
  // G$ earned, spent and withdrawn: the server's ledger of on-chain events (src/lib/ledger).
  const ledger = useGLedger(profileAddress);
  const liveBalance = useLiveGBalance(profileAddress);
  // The contract's own rate words the UBI caption; before the UBI upgrade it reads as unavailable.
  const ubiRate = useUbiContribution();
  // Rank: the same first leaderboard page the play and leaderboard screens use (no per-wallet lookup exists).
  const standing = useLeaderboardTop(profileAddress);
  const invites = useInviteCounts(profileAddress);
  const queryClient = useQueryClient();
  // Admin-only preview of the feedback form before it opens (?previewFeedback=1 on your own profile).
  const [feedbackPreview, setFeedbackPreview] = useState(false);
  useEffect(() => { setFeedbackPreview(feedbackPreviewRequested(window.location.search, viewerAddress)); }, [viewerAddress]);
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState<"address" | "link" | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  const flashCopied = useCallback((what: "address" | "link") => {
    setCopied(what);
    clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(null), 2000);
  }, []);
  // A saved username changes the core profile row: read it again when the editor closes.
  const closeEditor = useCallback(() => {
    setEditing(false);
    queryClient.invalidateQueries({ queryKey: ["profile-player-core", profileAddress] });
  }, [queryClient, profileAddress]);

  useEffect(() => {
    (async () => {
      setResolving(true);

      if (isAddress(decodedIdentifier)) {
        setProfileAddress(decodedIdentifier.toLowerCase());
        setNotFound(false);
      } else {
        const result = await resolveIdentifier(decodedIdentifier, SUBGRAPH_URL);
        if (result?.found && result.address) {
          setProfileAddress(result.address);
          setNotFound(false);
        } else {
          setNotFound(true);
        }
      }

      setResolving(false);
    })();
  }, [decodedIdentifier]);

  const isOwnProfile = viewerAddress && profileAddress && viewerAddress.toLowerCase() === profileAddress.toLowerCase();

  if (resolving) {
    return (
      <div className="profile-not-found">
        <div className="profile-not-found__title">Loading...</div>
      </div>
    );
  }

  if (notFound || !profileAddress) {
    return (
      <div className="profile-not-found">
        <div className="profile-not-found__title">Player not found</div>
        <p className="profile-not-found__desc">
          We couldn't find a player with the username or address "{decodedIdentifier}".
        </p>
      </div>
    );
  }

  // Page-level error: only if CORE query fails after we have an address to query.
  // Never shown if player loaded, even if secondary sources (G$, streak) fail.
  if (error && !player && !coreLoading) {
    return (
      <div className="profile-not-found">
        <div className="profile-not-found__title">Couldn't load profile</div>
        <p className="profile-not-found__desc">{error}</p>
      </div>
    );
  }

  // Player not found in subgraph (core query succeeded but returned no data)
  if (!loading && !player) {
    return (
      <div className="profile-not-found">
        <div className="profile-not-found__title">Player not found</div>
        <p className="profile-not-found__desc">This player hasn't joined BlockSlide yet.</p>
      </div>
    );
  }

  const username = player?.username || null;
  const isVerified = player?.isVerified ?? false;

  const xp = player?.xp ? parseInt(player.xp) : 0;
  const bestScore = player?.bestScore ? parseInt(player.bestScore) : 0;
  const gamesPlayed = player?.gamesPlayed ?? 0;
  const streakCount = streak ? Number(streak) : 0;

  // Earned (rewards + prizes + referral payouts), Spent (Shop) and Withdrawn (Send G$): the ledger.
  const gCards = playerCards(ledger);
  const ubiCard = ubiStat({ rate: ubiRate, totals: ubi });

  const refLink = `${PRODUCTION_URL}/?ref=${profileAddress}`;

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(refLink);
      flashCopied("link");
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  };

  const handleCopyAddress = async () => {
    try {
      await navigator.clipboard.writeText(profileAddress);
      flashCopied("address");
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  };

  const handleShareLink = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `${username ? `${username} on` : ""} BlockSlide`,
          text: "Join me in playing BlockSlide — 2048 onchain with G$ rewards!",
          url: refLink,
        });
      } catch (err) {
        console.error("Share failed:", err);
      }
    } else {
      await handleCopyLink();
    }
  };

  const coreError = !!error && !player;
  const inviteCounts = invites.data ? { joined: invites.data.joined, played: invites.data.played } : null;
  const referral = inviteNote(invites.isError ? "error" : inviteCounts);

  return (
    <ProfileLayout>
      <ProfileHeader
        address={profileAddress}
        username={username}
        verified={isVerified}
        isOwn={!!isOwnProfile}
        copied={copied === "address"}
        onCopyAddress={handleCopyAddress}
        onEdit={() => setEditing(true)}
      />

      <div className="profile2__stats">
        <ProfileStat label="Current Rank" stat={rankStat({ loading: standing.isLoading, error: standing.isError, rank: standing.rank, pageSize: standing.pageSize })} />
        <ProfileStat label="Personal Best" stat={coreLoading ? null : countStat(coreError ? null : bestScore, "High score record") ?? { value: "Unavailable", note: "Profile can't be read right now", tone: "empty" }} />
        <ProfileStat label="Best Solve Time" stat={SOLVE_TIME_STAT} />
        <ProfileStat label="Games Played" stat={coreLoading ? null : countStat(coreError ? null : gamesPlayed, "Total career runs") ?? { value: "Unavailable", note: "Profile can't be read right now", tone: "empty" }} />
      </div>

      {/* The other figures the profile has always shown, kept below the designed four. */}
      <div className="profile2__more stat-cards-grid">
        <StatCard label="XP" value={coreLoading ? null : xp.toLocaleString()} loading={coreLoading} error={coreError} />
        <StatCard label="Current Streak" value={streakLoading ? null : streakCount} loading={streakLoading} error={false} />
        <StatCard
          label="G$ Earned"
          value={gCards?.earned.value ?? null}
          note={gCards?.earned.note}
          title={gCards?.earned.title}
          muted={gCards?.earned.muted}
          loading={!gCards}
        />
        <StatCard label="G$ Spent" value={gCards?.spent.value ?? null} note={gCards?.spent.note} muted={gCards?.spent.muted} loading={!gCards} />
        <StatCard
          label="UBI contributed"
          value={ubiCard.state === "shown" ? ubiCard.value : null}
          loading={ubiCard.state === "loading"}
          note={ubiCard.state === "shown" ? ubiCard.note : undefined}
          muted={ubiCard.state === "shown" && ubiCard.muted}
          title={ubiCard.state === "shown" ? ubiCard.title : undefined}
        />
        <StatCard label="G$ Withdrawn" value={gCards?.withdrawn.value ?? null} note={gCards?.withdrawn.note} muted={gCards?.withdrawn.muted} loading={!gCards} />
        <StatCard
          label="G$ Balance"
          value={liveBalance.error ? "Unavailable" : liveBalance.wei === null ? null : formatG(liveBalance.wei)}
          muted={liveBalance.error}
          note={liveBalance.error ? "Celo can't be read right now" : "Live from Celo"}
          loading={liveBalance.loading}
        />
        <StatCard
          label="Players invited"
          value={inviteCounts ? (inviteCounts.played ?? inviteCounts.joined) : null}
          loading={invites.isLoading}
          error={invites.isError}
          note={invites.data ? invitedNote(invites.data) : undefined}
        />
      </div>

      {isOwnProfile && <DailyRewardsCard address={profileAddress as `0x${string}`} verified={!!isVerified} />}
      {isOwnProfile && XP_CONVERSION_ENABLED && <XpConversionCard address={profileAddress as `0x${string}`} verified={!!isVerified} />}
      {(isOwnProfile || feedbackPreview) && (
        <FeedbackCard address={profileAddress ?? undefined} isOwn={!!isOwnProfile} verified={!!isVerified} preview={feedbackPreview} />
      )}
      {isOwnProfile && <XCampaignCard address={profileAddress ?? undefined} isOwn={!!isOwnProfile} verified={!!isVerified} />}

      <ProfileRewards address={profileAddress} />

      <ProfileBadges address={profileAddress} isOwn={!!isOwnProfile} />

      <div className={`profile2__body ${isOwnProfile ? "" : "profile2__body--single"}`}>
        <RunHistoryCard />
        {isOwnProfile && (
          <OwnInviteCard
            counts={invites.data ?? null}
            address={profileAddress}
            refLink={refLink}
            copied={copied === "link"}
            referral={referral}
            canList={(inviteCounts?.joined ?? 0) > 0}
            onCopy={handleCopyLink}
            onShare={handleShareLink}
          />
        )}
      </div>

      {CHALLENGES_ENABLED && <ChallengesCard address={profileAddress} />}

      {editing && isOwnProfile && <UsernameModal onClose={closeEditor} />}
    </ProfileLayout>
  );
}

/** The Badges section; renders nothing until the badges contract is configured (BADGES_ADDRESS). */
function ProfileBadges({ address, isOwn }: { address: string; isOwn: boolean }) {
  const badges = useBadges(address, isOwn);
  if (!badges.enabled) return null;
  return (
    <BadgesCard
      tiles={badges.tiles}
      canClaim={badges.canClaim}
      pending={badges.pending}
      error={badges.error}
      claimed={badges.claimed}
      onClaim={badges.claim}
    />
  );
}

/** "7 played · 5 verified · 12 joined via invite link", leaving out what can't be read right now. */
function invitedNote(c: InviteCounts): string {
  // When played can't be read the card's number is the joined count, so it isn't repeated here.
  const parts = c.played === null
    ? [c.verified === null ? null : `${c.verified} verified`, "joined via invite link"]
    : ["played", c.verified === null ? null : `${c.verified} verified`, `${c.joined} joined via invite link`];
  return parts.filter(Boolean).join(" · ");
}

/**
 * The invite card on the viewer's own profile, which alone may ask the wallet to sign: for the
 * invitee list and for a referral payment request.
 */
function OwnInviteCard({ address, counts, ...card }: {
  address: string;
  counts: InviteCounts | null;
  refLink: string;
  copied: boolean;
  referral: string | null;
  canList: boolean;
  onCopy: () => void;
  onShare: () => void;
}) {
  const invitees = useMyInvitees(address);
  const payout = useRequestPayout(address);
  return (
    <InviteCard {...card} list={invitees.state} onShowList={invitees.load} onHideList={invitees.hide}>
      <ReferralRewards
        counts={counts && { joined: counts.joined, played: counts.played, verified: counts.verified, eligible: counts.eligible }}
        payout={counts?.payout ?? null}
        connected={address}
        request={payout.state}
        onRequest={payout.request}
        onDone={payout.reset}
        details={invitees.state.status === "shown" ? invitees.state.lastDecision : null}
        onShowDetails={invitees.load}
      />
    </InviteCard>
  );
}
