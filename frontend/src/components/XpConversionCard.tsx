// The profile's Convert XP card. Shown only when NEXT_PUBLIC_XP_CONVERSION=true and the contract is V9+.
import { useEffect, useState } from "react";
import { useXpConversion, useConvertXp, useConversionClaims, useClaimConversion } from "../hooks/useXpConversion";
import { conversionView, estimateG, formatGWei, weekStartSec, XP_CONVERSION_ENABLED } from "../lib/xpConversion";
import { LineIcon } from "./FeelFx";

interface Props {
  address: `0x${string}` | undefined;
  verified: boolean;
}

export default function XpConversionCard({ address, verified }: Props) {
  const [now, setNow] = useState(() => Date.now());
  const data = useXpConversion(address, now);
  const { status, error, convert, reset } = useConvertXp();
  const claims = useConversionClaims(address, now, data.live);
  const claimer = useClaimConversion();
  const [amountText, setAmountText] = useState("");

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    const onChange = () => { data.refetch(); claims.refetch(); };
    window.addEventListener("xpConversionChanged", onChange);
    return () => { clearInterval(t); window.removeEventListener("xpConversionChanged", onChange); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.refetch]);

  if (!XP_CONVERSION_ENABLED || !data.live) return null;

  const view = conversionView({
    verified,
    spendableXp: data.spendableXp ?? 0n,
    params: data.params,
    week: data.week,
    personConvertedXp: data.personConvertedXp,
    nowSec: data.nowSec,
    totalXp: data.totalXp,
    freeWei: data.freeWei,
  });

  const amount = /^\d+$/.test(amountText) ? BigInt(amountText) : 0n;
  const amountOk = amount > 0n && amount <= view.maxConvertXp;
  const busy = status === "signing" || status === "confirming";

  const claimBusy = claimer.status === "signing" || claimer.status === "confirming";
  const onClaim = async () => {
    if (!address || claims.rows.length === 0) return;
    await claimer.claim(claims.rows.map((r) => r.week), address);
  };
  const dateOf = (week: bigint) => new Date(weekStartSec(week) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

  const onConvert = async () => {
    if (!address || !amountOk) return;
    const ok = await convert(amount, address);
    if (ok) setAmountText("");
  };

  return (
    <section className="dr-card xpc-card" aria-labelledby="xpc-title">
      <div className="dr-card__head">
        <div className="dr-card__titles">
          <p className="dr-card__eyebrow">XP to G$</p>
          <h3 className="dr-card__amount" id="xpc-title">{view.spendableXp.toLocaleString("en-US")} spendable XP</h3>
          <p className="dr-card__meta"><LineIcon name="target" size={14} /> {view.endsInLabel}</p>
        </div>
      </div>

      <dl className="xpc-facts">
        <div><dt>Total XP</dt><dd>{view.totalXpLabel}</dd></div>
        <div><dt>Rate</dt><dd>{view.rateLabel}</dd></div>
        <div><dt>This week&apos;s pool</dt><dd>{view.poolLabel}</dd></div>
        <div><dt>Minimum</dt><dd>{view.minXp.toLocaleString("en-US")} XP per conversion</dd></div>
        <div><dt>Weekly cap</dt><dd>{view.capXp.toLocaleString("en-US")} XP per person</dd></div>
        <div><dt>Cap left</dt><dd>{view.capLeftXp.toLocaleString("en-US")} XP</dd></div>
        <div><dt>Week ends</dt><dd>{view.weekEndsWatLabel}</dd></div>
        <div><dt>Claims open</dt><dd>When the week ends</dd></div>
      </dl>
      <p className="xpc-note">Only XP earned since the 28 Dec upgrade can be converted. Converting doesn&apos;t change your leaderboard XP, streaks or bounty eligibility.</p>
      <p className="xpc-note">The rate is pool divided by the XP converted so far, up to {view.ceilingLabel} G$ per XP. It is final when the week closes.</p>

      {view.canConvert ? (
        <>
          <label className="xpc-field" htmlFor="xpc-amount">
            <span>XP to convert</span>
            <span className="xpc-field__row">
              <input
                id="xpc-amount"
                inputMode="numeric"
                value={amountText}
                onChange={(e) => { setAmountText(e.target.value.replace(/[^\d]/g, "")); if (status !== "idle") reset(); }}
                placeholder={`Up to ${view.maxConvertXp.toLocaleString("en-US")}`}
                disabled={busy}
              />
              <button type="button" className="btn xpc-max" onClick={() => setAmountText(view.maxConvertXp.toString())} disabled={busy}>Max</button>
            </span>
          </label>
          <p className="xpc-estimate">
            {amountOk
              ? `About ${estimateG(amount, view.rateWei)} G$ at today's rate`
              : `Enter up to ${view.maxConvertXp.toLocaleString("en-US")} XP`}
          </p>
          <button type="button" className="btn btn--primary btn--block dr-card__primary" onClick={onConvert} disabled={!amountOk || busy}>
            {status === "signing" ? "Confirm in your wallet" : status === "confirming" ? "Converting..." : "Convert XP"}
          </button>
        </>
      ) : (
        <p className="xpc-blocked" role="status">{view.blockedReason}</p>
      )}

      {claims.rows.length > 0 && (
        <div className="xpc-claims" aria-labelledby="xpc-claims-title">
          <h4 className="xpc-claims__title" id="xpc-claims-title">G$ ready to claim</h4>
          <ul className="xpc-claims__list">
            {claims.rows.map((r) => (
              <li key={r.week.toString()}>
                <span>Week of {dateOf(r.week)}</span>
                <span>{formatGWei(r.amountWei, 2)} G$</span>
              </li>
            ))}
          </ul>
          <p className="xpc-note">Claims don&apos;t expire. A week that has ended is paid at its final rate; if it is still being closed, the amount shown is the rate it will close at.</p>
          <button type="button" className="btn btn--primary btn--block dr-card__primary" onClick={onClaim} disabled={claimBusy}>
            {claimer.status === "signing" ? "Confirm in your wallet" : claimer.status === "confirming" ? "Claiming..." : `Claim ${formatGWei(claims.totalWei, 2)} G$`}
          </button>
          {claimer.status === "done" && <p className="dr-card__success" role="status">Claimed. The G$ is on its way to your wallet.</p>}
          {claimer.status === "error" && claimer.error && <p className="dr-card__status dr-card__status--error" role="alert">{claimer.error}</p>}
        </div>
      )}

      {status === "done" && <p className="dr-card__success" role="status">Converted. Your share is set when the week closes.</p>}
      {status === "error" && error && <p className="dr-card__status dr-card__status--error" role="alert">{error}</p>}
    </section>
  );
}
