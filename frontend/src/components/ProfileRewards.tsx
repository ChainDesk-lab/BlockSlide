import { useProfileRewards } from "../hooks/useProfileRewards";
import { celoscanTx } from "../lib/profileRewards";
import { CoinIcon } from "./icons";

/**
 * "Rewards from BlockSlide" on a profile: the paid campaign payouts to this wallet, each with its
 * transaction. Renders nothing when there are none, or when they can't be read (never a false zero).
 */
export default function ProfileRewards({ address }: { address: string | null }) {
  const { data } = useProfileRewards(address);
  if (!data || data.items.length === 0) return null;

  return (
    <section className="profile-rewards" aria-labelledby="profile-rewards-title">
      <header className="profile-rewards__head">
        <CoinIcon size={18} className="profile-rewards__icon" />
        <h2 id="profile-rewards-title" className="profile-rewards__title">Rewards from BlockSlide</h2>
        <span className="profile-rewards__total">{data.totalG.toLocaleString("en-US")} G$ total</span>
      </header>
      <ul className="profile-rewards__list">
        {data.items.map((r) => (
          <li key={r.id} className="profile-rewards__row">
            <span className="profile-rewards__kind">{r.label}</span>
            <span className="profile-rewards__amount">{r.amountG.toLocaleString("en-US")} G$</span>
            <span className="profile-rewards__date">
              {new Date(r.paidAt).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" })}
            </span>
            <a className="profile-rewards__link" href={celoscanTx(r.txHash)} target="_blank" rel="noreferrer">
              View on Celoscan
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
