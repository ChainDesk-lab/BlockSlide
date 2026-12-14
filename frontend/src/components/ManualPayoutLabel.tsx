import { isManualOneOff } from "../lib/referrals";

/**
 * On /admin/payouts: marks a payout request an admin created by hand with the owner's approval
 * (scripts/manual-referral-payout.ts, rules MANUAL_ONEOFF_RULES) and shows its approval note. Its
 * referrals aren't re-checked against the referral rules; it is paid and marked paid like any other.
 * Renders nothing for an ordinary request.
 */
export function ManualPayoutLabel({ rules, note }: { rules?: unknown; note?: string }) {
  if (!isManualOneOff({ rules })) return null;
  return (
    <div className="admin__manual" role="note">
      <span className="admin__tag admin__tag--manual">Manual one-off</span>
      <p className="admin__manual-note">{note?.trim() ? note : "No approval note was saved with this request."}</p>
      <p className="admin__hint">
        Created by an admin with the owner&apos;s approval, not requested by the player. Its referrals aren&apos;t
        re-checked against the referral rules.
      </p>
    </div>
  );
}
