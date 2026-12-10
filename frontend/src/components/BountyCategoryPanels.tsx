"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { formatAddress, getAvatarGradient } from "../lib/profileUtils";
import { ordinal, prizePoolUsd } from "../lib/bountyEligibility";
import { gForUsd, type GdPrice } from "../lib/gdPrice";
import { DAILY_TOP, type CategoryPlayer, type DailyBoardRow, type DayBoard, type PublicCategories } from "../lib/bountyCategories";
import type { PublicBounty } from "../lib/bountyStandings";

/**
 * Bounties with categories (Bounty 5): prizes in dollars and G$, the rules, the player's own progress,
 * the Shoppers and Daily players lists, and the daily leaderboard. Data: /api/bounties/activity
 * (lib/bountyCategories) and /api/gd-price.
 */

const zoneOf = (b: Pick<PublicBounty, "timeZone">) => b.timeZone?.iana ?? "UTC";
const zoneLabel = (b: Pick<PublicBounty, "timeZone">) => b.timeZone?.label ?? "UTC";
const fmtDayTime = (iso: string, zone: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: zone });
/** A day's end is exclusive (12:00); show the last minute (11:59). */
const lastMinute = (iso: string) => new Date(Date.parse(iso) - 60_000).toISOString();
const fmtXp = (xp: string | number) => `${Number(xp).toLocaleString("en-US")} XP`;
const fmtG = (g: number) => `${g.toLocaleString("en-US")} G$`;
const fmtUsdShare = (usd: number) => `$${usd.toFixed(2)}`;

function useCountdown(target: string | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!target) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [target]);
  if (!target) return "";
  const diff = Math.max(0, Date.parse(target) - now);
  const h = Math.floor(diff / 3_600_000), m = Math.floor((diff % 3_600_000) / 60_000), s = Math.floor((diff % 60_000) / 1000);
  return `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}

function Name({ p }: { p: CategoryPlayer }) {
  return <Link href={`/profile/${p.id}`} className="bounty-leaderboard__name-link">{p.username || formatAddress(p.id)}</Link>;
}

function Avatar({ id }: { id: string }) {
  return <div className="bounty-leaderboard__avatar" style={{ background: getAvatarGradient(id) }} aria-hidden="true">{id.slice(2, 3).toUpperCase()}</div>;
}

// ── Prizes ──────────────────────────────────────────────────────────────

export function CategoryPrizes({ bounty, price }: { bounty: PublicBounty; price: GdPrice | null | undefined }) {
  const cat = bounty.categories!;
  const table = bounty.prizeTable ?? [];
  const total = prizePoolUsd(table) + (cat.shoppers?.poolUsd ?? 0) + (cat.dailyPlayers?.poolUsd ?? 0);
  const g = (usd: number) => (price ? `≈ ${fmtG(gForUsd(usd, price.usdPerG))}` : "–");
  return (
    <div className="bounty-prizes bounty-cat-prizes">
      <table className="bounty-prizes__table">
        <caption className="bounty-prizes__caption">Prize pool: ${total} in G$</caption>
        <thead>
          <tr><th scope="col">Category</th><th scope="col">Prize</th><th scope="col">In G$ today</th></tr>
        </thead>
        <tbody>
          {table.map((p) => (
            <tr key={p.place} className={`bounty-prizes__row bounty-prizes__row--${p.place}`}>
              <th scope="row">{p.place === 1 ? "1st · Grand prize" : `${ordinal(p.place)} by XP`}</th>
              <td>${p.usd}</td>
              <td>{g(p.usd)}</td>
            </tr>
          ))}
          {cat.shoppers && (
            <tr className="bounty-prizes__row">
              <th scope="row">Shoppers ({cat.shoppers.minPurchases}+ purchases)</th>
              <td>${cat.shoppers.poolUsd} shared</td>
              <td>{g(cat.shoppers.poolUsd)}</td>
            </tr>
          )}
          {cat.dailyPlayers && (
            <tr className="bounty-prizes__row">
              <th scope="row">Daily players ({cat.dailyPlayers.consecutiveDays} days in a row)</th>
              <td>${cat.dailyPlayers.poolUsd} shared</td>
              <td>{g(cat.dailyPlayers.poolUsd)}</td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="bounty-prizes__note">
        Prizes are set in US dollars and paid in G$ at the CoinMarketCap price on the day they&apos;re paid, so the G$ amount can change.
        {price
          ? ` Today: 1 G$ = $${price.usdPerG.toPrecision(3)} (CoinMarketCap).`
          : " Today's G$ amount isn't available right now."}
        {" "}The Shoppers and Daily players pools are split equally among everyone who qualifies.
      </p>
    </div>
  );
}

// ── Rules ───────────────────────────────────────────────────────────────

export function CategoryRules({ bounty, dayStarts }: { bounty: PublicBounty; dayStarts: string[] }) {
  const cat = bounty.categories!;
  const zone = zoneOf(bounty), label = zoneLabel(bounty);
  const days = dayStarts.slice(0, -1).map((start, i) => ({ day: i + 1, start, end: dayStarts[i + 1] }));
  return (
    <div className="bounty-rules">
      <ul className="bounty-rules__list">
        <li><strong>Top 5 by bounty XP.</strong> Everyone starts at 0: only XP earned during the bounty counts. The five highest eligible players win {bounty.prizeTable?.map((p) => `$${p.usd}`).join(", ")}. 1st place is the grand prize.</li>
        {cat.shoppers && (
          <li><strong>Shoppers.</strong> Make {cat.shoppers.minPurchases} or more Shop purchases during the bounty (any item, paid in G$). Each paid purchase transaction counts once, so buying several items in one transaction counts as one. Everyone who reaches {cat.shoppers.minPurchases} shares ${cat.shoppers.poolUsd} equally.</li>
        )}
        {cat.dailyPlayers && (
          <li><strong>Daily players.</strong> Finish at least one game on {cat.dailyPlayers.consecutiveDays} bounty days in a row. Only finished games count (streak shields don&apos;t), and one missed day starts the count again. Everyone who makes it shares ${cat.dailyPlayers.poolUsd} equally.</li>
        )}
        {cat.dailyLeaderboard && (
          <li><strong>Daily leaderboard.</strong> Resets every bounty day at {fmtDayTime(dayStarts[0], zone).split(", ").pop()} {label} and ranks players by the XP they earned that day. The top 3 each day are shown as daily winners: recognition only, no separate prize.</li>
        )}
        <li><strong>Who can win.</strong> GoodDollar-verified players, checked when the bounty ends. Team and admin wallets are excluded from every category. Everything is counted from on-chain game events.</li>
        <li><strong>More than one prize.</strong> You can win in more than one category: for example, a Top 5 place, a Shoppers share and a Daily players share.</li>
      </ul>
      <details className="bounty-rules__days">
        <summary>Bounty days (noon to noon {label})</summary>
        <ol className="bounty-rules__day-list">
          {days.map((d) => (
            <li key={d.day}>Day {d.day}: {fmtDayTime(d.start, zone)} → {fmtDayTime(lastMinute(d.end), zone)} {label}</li>
          ))}
        </ol>
      </details>
    </div>
  );
}

// ── Your progress ───────────────────────────────────────────────────────

function DayDots({ days, total, today }: { days: boolean[]; total: number; today: number | null }) {
  return (
    <span className="bounty-days" aria-label={`Played on ${days.filter(Boolean).length} of ${days.length} days so far`}>
      {Array.from({ length: total }, (_, i) => {
        const day = i + 1;
        const state = i < days.length ? (days[i] ? "played" : day === today ? "today" : "missed") : "future";
        return <span key={day} className={`bounty-days__dot bounty-days__dot--${state}`} title={`Day ${day}: ${state === "today" ? "not played yet today" : state}`} />;
      })}
    </span>
  );
}

export function YourProgress({ cats, address, bounty }: { cats: PublicCategories | undefined; address: string | undefined; bounty: PublicBounty }) {
  const label = zoneLabel(bounty);
  if (!address) return <p className="bounty-progress__empty">Sign in to see your progress in each category.</p>;
  if (!cats || cats.status === "upcoming") {
    return <p className="bounty-progress__empty">Your progress appears here when the bounty starts ({fmtDayTime(bounty.startTime, zoneOf(bounty))} {label}).</p>;
  }
  const me = address.toLowerCase();
  const shop = cats.shoppers?.players.find((r) => r.id === me);
  const daily = cats.dailyPlayers?.players.find((r) => r.id === me);
  const todayBoard = cats.today ? cats.daily?.find((d) => d.day === cats.today) : undefined;
  const todayRow = todayBoard?.rows.find((r) => r.id === me);
  const verified = shop?.verified ?? daily?.verified ?? todayRow?.verified ?? null;
  const totalDays = cats.dayStarts.length - 1;
  const min = cats.shoppers?.minPurchases ?? 0;
  const need = cats.dailyPlayers?.consecutiveDays ?? 0;
  const purchases = shop?.purchases ?? 0;
  return (
    <div className="bounty-progress">
      {verified === false && (
        <p className="bounty-checks__line bounty-checks__line--warn">You&apos;re not GoodDollar verified yet. Verify before the bounty ends, or your progress won&apos;t count for a prize.</p>
      )}
      {cats.shoppers && (
        <div className="bounty-progress__item">
          <span className="bounty-progress__label">Shoppers</span>
          <span className="bounty-progress__value">{purchases >= min ? "✓ " : ""}{Math.min(purchases, 999)} / {min} purchases</span>
          <span className="bounty-progress__bar" aria-hidden="true"><span style={{ width: `${Math.min(100, (purchases / Math.max(1, min)) * 100)}%` }} /></span>
        </div>
      )}
      {cats.dailyPlayers && (
        <div className="bounty-progress__item">
          <span className="bounty-progress__label">Daily players</span>
          <span className="bounty-progress__value">
            {(daily?.bestRun ?? 0) >= need ? `✓ ${need} days in a row reached` : `${daily?.currentRun ?? 0} day${daily?.currentRun === 1 ? "" : "s"} in a row`}
          </span>
          <DayDots days={daily?.days ?? Array.from({ length: Math.min(cats.today ?? 0, totalDays) }, () => false)} total={totalDays} today={cats.status === "live" ? cats.today : null} />
        </div>
      )}
      {cats.daily && cats.status === "live" && (
        <div className="bounty-progress__item">
          <span className="bounty-progress__label">Today (day {cats.today})</span>
          <span className="bounty-progress__value">{todayRow ? `${fmtXp(todayRow.xp)} · #${todayRow.rank} today` : "No XP yet today"}</span>
        </div>
      )}
    </div>
  );
}

// ── Lists ───────────────────────────────────────────────────────────────

const LIST_MAX = 25;

function ScanNotes({ cats }: { cats: PublicCategories }) {
  return (
    <>
      {!cats.scan.complete && <p className="bounty-checks__line bounty-checks__line--warn">Counts are still catching up with the chain, so a number may rise.</p>}
      {cats.status === "live" && <p className="bounty-checks__line">Live and provisional: GoodDollar verification is checked again when the bounty ends.</p>}
      {cats.status === "ended" && cats.scan.provisional && <p className="bounty-checks__line bounty-checks__line--warn">Provisional: some checks aren&apos;t complete yet.</p>}
    </>
  );
}

function VerifiedBadge({ v }: { v: boolean | null }) {
  if (v === true) return null;
  return <span className={`bounty-badge bounty-badge--${v === false ? "no" : "unknown"}`}>{v === false ? "Not GoodDollar verified" : "Verification pending"}</span>;
}

export function ShoppersList({ cats, price }: { cats: PublicCategories; price: GdPrice | null | undefined }) {
  const s = cats.shoppers;
  if (!s) return null;
  const shown = s.players.slice(0, LIST_MAX);
  return (
    <div className="bounty-cat">
      <h3 className="bounty-card__section-title">Shoppers: {s.minPurchases}+ purchases</h3>
      <p className="bounty-cat__summary">
        {s.qualifiers === 0 ? `No one has reached ${s.minPurchases} purchases yet.` : `${s.qualifiers} player${s.qualifiers === 1 ? "" : "s"} qualified so far: ${fmtUsdShare(s.shareUsd ?? 0)} each`}
        {s.qualifiers > 0 && price ? ` (≈ ${fmtG(gForUsd(s.shareUsd ?? 0, price.usdPerG))})` : ""}
        {s.qualifiers > 0 ? "." : ""}
      </p>
      {shown.length > 0 && (
        <ol className="bounty-leaderboard__list">
          {shown.map((r) => (
            <li key={r.id} className={`bounty-leaderboard__entry ${r.qualified ? "bounty-leaderboard__entry--prize" : ""}`}>
              <Avatar id={r.id} />
              <div className="bounty-leaderboard__who">
                <div className="bounty-leaderboard__name"><Name p={r} /></div>
                <span className="bounty-badges"><VerifiedBadge v={r.verified} /></span>
              </div>
              <span className="bounty-leaderboard__xp">{r.purchases >= s.minPurchases ? "✓ " : ""}{r.purchases} / {s.minPurchases}</span>
            </li>
          ))}
        </ol>
      )}
      {s.players.length > shown.length && <p className="bounty-checks__line">And {s.players.length - shown.length} more with fewer purchases.</p>}
      <ScanNotes cats={cats} />
    </div>
  );
}

export function DailyPlayersList({ cats, price }: { cats: PublicCategories; price: GdPrice | null | undefined }) {
  const d = cats.dailyPlayers;
  if (!d) return null;
  const totalDays = cats.dayStarts.length - 1;
  const shown = d.players.slice(0, LIST_MAX);
  return (
    <div className="bounty-cat">
      <h3 className="bounty-card__section-title">Daily players: {d.consecutiveDays} days in a row</h3>
      <p className="bounty-cat__summary">
        {d.qualifiers === 0 ? `No one has played ${d.consecutiveDays} days in a row yet.` : `${d.qualifiers} player${d.qualifiers === 1 ? "" : "s"} qualified so far: ${fmtUsdShare(d.shareUsd ?? 0)} each`}
        {d.qualifiers > 0 && price ? ` (≈ ${fmtG(gForUsd(d.shareUsd ?? 0, price.usdPerG))})` : ""}
        {d.qualifiers > 0 ? "." : ""}
      </p>
      {shown.length > 0 && (
        <ol className="bounty-leaderboard__list">
          {shown.map((r) => (
            <li key={r.id} className={`bounty-leaderboard__entry ${r.qualified ? "bounty-leaderboard__entry--prize" : ""}`}>
              <Avatar id={r.id} />
              <div className="bounty-leaderboard__who">
                <div className="bounty-leaderboard__name"><Name p={r} /></div>
                <span className="bounty-badges">
                  <DayDots days={r.days} total={totalDays} today={cats.status === "live" ? cats.today : null} />
                  <VerifiedBadge v={r.verified} />
                </span>
              </div>
              <span className="bounty-leaderboard__xp">
                {r.bestRun >= d.consecutiveDays ? `✓ ${d.consecutiveDays} in a row` : `${r.currentRun} day${r.currentRun === 1 ? "" : "s"} in a row`}
              </span>
            </li>
          ))}
        </ol>
      )}
      {d.players.length > shown.length && <p className="bounty-checks__line">And {d.players.length - shown.length} more.</p>}
      <ScanNotes cats={cats} />
    </div>
  );
}

// ── Daily leaderboard ───────────────────────────────────────────────────

function BoardRow({ r, me }: { r: DailyBoardRow; me: boolean }) {
  return (
    <li className={`bounty-leaderboard__entry ${r.rank <= 3 ? "bounty-leaderboard__entry--prize" : ""} ${me ? "bounty-leaderboard__entry--me" : ""}`}>
      <span className="bounty-leaderboard__rank">#{r.rank}</span>
      <Avatar id={r.id} />
      <div className="bounty-leaderboard__name"><Name p={r} />{me ? " (you)" : ""}</div>
      <span className="bounty-leaderboard__xp">{fmtXp(r.xp)}</span>
    </li>
  );
}

const MEDAL = ["🥇", "🥈", "🥉"];

function PastWinners({ boards, bounty, heading }: { boards: DayBoard[]; bounty: PublicBounty; heading: string }) {
  const zone = zoneOf(bounty), label = zoneLabel(bounty);
  const past = boards.filter((b) => b.final).sort((a, b) => b.day - a.day);
  if (past.length === 0) return null;
  return (
    <div className="bounty-daily__winners">
      <h4 className="bounty-daily__subtitle">{heading}</h4>
      {past.map((b) => (
        <div key={b.day} className="bounty-daily__day">
          <p className="bounty-daily__day-title">Day {b.day} · {fmtDayTime(b.start, zone)} → {fmtDayTime(lastMinute(b.end), zone)} {label}</p>
          {b.rows.length === 0
            ? <p className="bounty-checks__line">No eligible player earned XP that day.</p>
            : (
              <ol className="bounty-daily__podium">
                {b.rows.slice(0, 3).map((r, i) => (
                  <li key={r.id}><span aria-hidden="true">{MEDAL[i]}</span> <Name p={r} /> <span className="bounty-daily__xp">{fmtXp(r.xp)}</span></li>
                ))}
              </ol>
            )}
        </div>
      ))}
    </div>
  );
}

export function DailyLeaderboard({ cats, bounty, address, overall }: { cats: PublicCategories | undefined; bounty: PublicBounty; address: string | undefined; overall: ReactNode }) {
  const [tab, setTab] = useState<"today" | "overall">("today");
  const countdown = useCountdown(cats?.status === "live" ? cats.nextResetAt : null);
  const me = address?.toLowerCase();
  const zone = zoneOf(bounty), label = zoneLabel(bounty);
  const totalDays = cats ? cats.dayStarts.length - 1 : 0;
  const board = cats?.today ? cats.daily?.find((d) => d.day === cats.today) : undefined;
  const top = board?.rows.slice(0, DAILY_TOP) ?? [];
  const mine = me ? board?.rows.find((r) => r.id === me) : undefined;

  return (
    <div className="bounty-daily">
      <div className="bounty-tabs" role="tablist" aria-label="Leaderboard">
        <button type="button" role="tab" aria-selected={tab === "today"} className={`bounty-tabs__tab ${tab === "today" ? "is-active" : ""}`} onClick={() => setTab("today")}>
          {cats?.status === "ended" ? "Daily" : "Today"}
        </button>
        <button type="button" role="tab" aria-selected={tab === "overall"} className={`bounty-tabs__tab ${tab === "overall" ? "is-active" : ""}`} onClick={() => setTab("overall")}>
          Bounty (overall)
        </button>
      </div>

      {tab === "overall" ? overall : (
        <div role="tabpanel">
          {!cats ? <p className="bounty-leaderboard__loading">Loading today&apos;s board…</p>
            : cats.status === "upcoming" ? (
              <p className="bounty-leaderboard__empty">The first daily board opens when the bounty starts ({fmtDayTime(bounty.startTime, zone)} {label}).</p>
            ) : (
              <>
                {cats.status === "live" && board && (
                  <div className="bounty-daily__head">
                    <span>Day {board.day} of {totalDays} · XP earned since {fmtDayTime(board.start, zone)} {label}</span>
                    <span>{board.day < totalDays ? "Resets in" : "Bounty ends in"} <span className="bounty-countdown">{countdown}</span></span>
                  </div>
                )}
                {cats.status === "live" && (
                  top.length === 0
                    ? <p className="bounty-leaderboard__empty">No one has earned XP today yet. Play a game to top the board.</p>
                    : (
                      <ol className="bounty-leaderboard__list">
                        {top.map((r) => <BoardRow key={r.id} r={r} me={r.id === me} />)}
                      </ol>
                    )
                )}
                {cats.status === "live" && mine && mine.rank > DAILY_TOP && (
                  <>
                    <p className="bounty-checks__line">Your place today:</p>
                    <ol className="bounty-leaderboard__list"><BoardRow r={mine} me /></ol>
                  </>
                )}
                {cats.status === "live" && me && !mine && board && <p className="bounty-checks__line">You haven&apos;t earned XP today yet.</p>}
                {cats.daily && <PastWinners boards={cats.daily} bounty={bounty} heading={cats.status === "live" ? "Yesterday's winners" : "Daily winners"} />}
                {cats.status === "live" && (cats.daily?.filter((d) => d.final).length ?? 0) === 0 && cats.dayStarts[1] && (
                  <p className="bounty-checks__line">The first daily winners are shown after {fmtDayTime(cats.dayStarts[1], zone)} {label}.</p>
                )}
                <p className="bounty-standings__note">Daily winners get recognition only, no separate prize. Ties go to whoever reached the XP first. GoodDollar verification is checked at the bounty&apos;s end, so a daily list can still change.</p>
              </>
            )}
        </div>
      )}
    </div>
  );
}
