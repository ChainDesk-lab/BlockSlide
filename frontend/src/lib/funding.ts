/**
 * Who sent CELO to a payment request's wallets, and what that suggests (pure; the Blockscout and
 * Redis reads live in fundingStore.ts). Shown to admins as a warning next to a pending request.
 * It flags, it never decides: the admin reviews and pays or rejects.
 *
 * A request is flagged when, among the wallets that sent CELO to its referrals:
 *  - one wallet funded SHARED_FUNDER_MIN or more of the referrals ("shared_funder");
 *  - the referrer funded a referral ("funded_by_referrer");
 *  - another referral in the same request funded a referral ("funded_by_referral").
 * Shared infrastructure is left out of the shared-funder check: the GoodDollar faucet, our own
 * wallets and contracts, DEX pools, and very busy contracts or wallets such as exchanges, which
 * fund many unrelated people.
 */
import {
  FUNDING_WALLET_ADDRESS, G_DOLLAR_ADDRESS, GAME2048_ADDRESS, GOODDOLLAR_FAUCET_ADDRESS, IDENTITY_ADDRESS,
} from "./constants";

export const SHARED_FUNDER_MIN = 3;
/** CELO's token contract on Celo: CELO moved as a token shows up as a transfer from a real sender, never from this. */
export const CELO_TOKEN_ADDRESS = "0x471ece3750da237f93b8e339c536989b8978a438";

/** One wallet's CELO senders: sender (lowercase) -> what it sent. */
export interface CeloSender {
  /** Transfers. */
  n: number;
  /** Total CELO, rounded to 4 decimals. */
  celo: number;
  /** ISO timestamps of the first and last transfer. */
  first: string;
  last: string;
}
export interface WalletFunding {
  address: string;
  senders: Record<string, CeloSender>;
  /** false when the history was longer than the pages read, so older senders may be missing. */
  complete: boolean;
}

/** What Blockscout says about a sender, enough to recognise infrastructure. */
export interface AddressInfo {
  isContract: boolean;
  /** An ordinary wallet that delegates to code (EIP-7702). Blockscout calls it a contract; it's a person's wallet. */
  delegated: boolean;
  name: string | null;
  txCount: number | null;
  transferCount: number | null;
}

/** Contract names that mean a pool, router or exchange. */
const DEX_NAME = /uniswap|ubeswap|sushi|curve|balancer|mento|pool|pair|router|swap|exchange|vault|bridge|\blp\b/i;
/** A contract with this many transactions or token transfers serves the public, not one person. */
export const HIGH_VOLUME_CONTRACT_TXS = 10_000;
export const HIGH_VOLUME_CONTRACT_TRANSFERS = 100_000;
/** A plain wallet this busy is an exchange or a service. */
export const HIGH_VOLUME_WALLET_TXS = 100_000;

/** Our own and GoodDollar's addresses that are never a sign of coordination, plus FUNDING_INFRA_ADDRESSES (comma-separated). */
export function knownInfrastructure(extra: string | undefined = process.env.FUNDING_INFRA_ADDRESSES): Map<string, string> {
  const known = new Map<string, string>([
    [GOODDOLLAR_FAUCET_ADDRESS.toLowerCase(), "GoodDollar faucet"],
    [FUNDING_WALLET_ADDRESS.toLowerCase(), "BlockSlide owner wallet"],
    [GAME2048_ADDRESS.toLowerCase(), "BlockSlide game contract"],
    [G_DOLLAR_ADDRESS.toLowerCase(), "G$ token"],
    [IDENTITY_ADDRESS.toLowerCase(), "GoodDollar identity contract"],
    [CELO_TOKEN_ADDRESS, "CELO token contract"],
  ]);
  for (const a of (extra ?? "").split(",").map((s) => s.trim().toLowerCase())) {
    if (/^0x[0-9a-f]{40}$/.test(a) && !known.has(a)) known.set(a, "listed in FUNDING_INFRA_ADDRESSES");
  }
  return known;
}

/** Why a sender counts as infrastructure, or null when it could be a person's wallet. */
export function infrastructureReason(info: AddressInfo): string | null {
  if (info.isContract && !info.delegated) {
    if (info.name && DEX_NAME.test(info.name)) return `DEX or exchange contract (${info.name})`;
    if ((info.txCount ?? 0) >= HIGH_VOLUME_CONTRACT_TXS || (info.transferCount ?? 0) >= HIGH_VOLUME_CONTRACT_TRANSFERS) {
      return `high-volume contract${info.name ? ` (${info.name})` : ""}`;
    }
  }
  if ((info.txCount ?? 0) >= HIGH_VOLUME_WALLET_TXS) return "high-volume wallet, likely an exchange";
  return null;
}

export interface FundingLink { from: string; to: string; n: number; celo: number; first: string; last: string }
export type FundingFlag =
  /** One wallet sent CELO to SHARED_FUNDER_MIN or more of the referrals. */
  | { kind: "shared_funder"; funder: string; links: FundingLink[]; alsoFundedReferrer: boolean }
  /** The referrer sent CELO to a referral. */
  | { kind: "funded_by_referrer"; link: FundingLink }
  /** Another referral in the same request sent CELO to a referral. */
  | { kind: "funded_by_referral"; link: FundingLink };

const linkOf = (from: string, to: string, s: CeloSender): FundingLink => ({ from, to, n: s.n, celo: s.celo, first: s.first, last: s.last });

/**
 * Funders shared by SHARED_FUNDER_MIN or more referrals, other than the referrer, the referrals
 * themselves and `known` infrastructure: the senders worth looking up before calling fundingFlags.
 */
export function sharedFunderCandidates(referrer: string, referrals: string[], funding: Record<string, WalletFunding | null>, known: Map<string, string>): string[] {
  const inRequest = new Set([referrer, ...referrals]);
  const count = new Map<string, number>();
  for (const r of referrals) {
    for (const from of Object.keys(funding[r]?.senders ?? {})) {
      if (!inRequest.has(from) && !known.has(from)) count.set(from, (count.get(from) ?? 0) + 1);
    }
  }
  return [...count].filter(([, n]) => n >= SHARED_FUNDER_MIN).map(([a]) => a).sort();
}

/**
 * The flags for one request. `infrastructure(address)` says whether a sender is shared
 * infrastructure (known or looked up); it is asked only about shared-funder candidates. Wallets
 * whose funding couldn't be read (null) simply add nothing; the caller reports them as unchecked.
 */
export function fundingFlags(input: {
  referrer: string;
  referrals: string[];
  funding: Record<string, WalletFunding | null>;
  infrastructure: (address: string) => boolean;
}): FundingFlag[] {
  const { referrer, referrals, funding } = input;
  const inRequest = new Set(referrals);
  const flags: FundingFlag[] = [];
  const byFunder = new Map<string, FundingLink[]>();

  for (const r of referrals) {
    for (const [from, s] of Object.entries(funding[r]?.senders ?? {})) {
      if (from === r) continue;
      if (from === referrer) flags.push({ kind: "funded_by_referrer", link: linkOf(from, r, s) });
      else if (inRequest.has(from)) flags.push({ kind: "funded_by_referral", link: linkOf(from, r, s) });
      else {
        const list = byFunder.get(from);
        if (list) list.push(linkOf(from, r, s)); else byFunder.set(from, [linkOf(from, r, s)]);
      }
    }
  }
  const referrerSenders = funding[referrer]?.senders ?? {};
  for (const [funder, links] of [...byFunder].sort(([a], [b]) => a.localeCompare(b))) {
    if (links.length < SHARED_FUNDER_MIN || input.infrastructure(funder)) continue;
    flags.push({ kind: "shared_funder", funder, links, alsoFundedReferrer: funder in referrerSenders });
  }
  const order = { shared_funder: 0, funded_by_referrer: 1, funded_by_referral: 2 } as const;
  return flags.sort((a, b) => order[a.kind] - order[b.kind]);
}

/**
 * Folds Blockscout's incoming CELO (native transfers, internal transfers and CELO token transfers)
 * into per-sender totals. The same movement can appear in more than one list, so entries are
 * de-duplicated by transaction, sender and amount.
 */
export function summarizeSenders(address: string, moves: Array<{ hash: string; from: string; wei: bigint; at: string }>): Record<string, CeloSender> {
  const seen = new Set<string>();
  const out: Record<string, CeloSender> = {};
  const self = address.toLowerCase();
  for (const m of [...moves].sort((a, b) => a.at.localeCompare(b.at))) {
    const from = m.from.toLowerCase();
    const key = `${m.hash.toLowerCase()}:${from}:${m.wei}`;
    if (m.wei <= 0n || from === self || seen.has(key)) continue;
    seen.add(key);
    const celo = Number(m.wei) / 1e18;
    const s = out[from];
    if (s) { s.n += 1; s.celo = Math.round((s.celo + celo) * 1e4) / 1e4; s.last = m.at; }
    else out[from] = { n: 1, celo: Math.round(celo * 1e4) / 1e4, first: m.at, last: m.at };
  }
  return out;
}

const celoText = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });
const dayText = (iso: string) => iso.slice(0, 10);
const linkText = (l: FundingLink) => `${celoText(l.celo)} CELO${l.n > 1 ? ` in ${l.n} transfers` : ""}, first on ${dayText(l.first)}`;

/**
 * A flag in plain words for the admin page. `name` turns an address into what to show for it
 * (username or short address); `referralCount` is the number of referrals in the request.
 */
export function describeFlag(flag: FundingFlag, name: (address: string) => string, referralCount: number): { title: string; details: string[] } {
  switch (flag.kind) {
    case "shared_funder":
      return {
        title: `${name(flag.funder)} sent CELO to ${flag.links.length} of the ${referralCount} referrals${flag.alsoFundedReferrer ? ", and to the referrer" : ""}.`,
        details: flag.links.map((l) => `${name(l.to)}: ${linkText(l)}`),
      };
    case "funded_by_referrer":
      return { title: `The referrer sent CELO to referral ${name(flag.link.to)}: ${linkText(flag.link)}.`, details: [] };
    case "funded_by_referral":
      return { title: `Referral ${name(flag.link.from)} sent CELO to referral ${name(flag.link.to)} in the same request: ${linkText(flag.link)}.`, details: [] };
  }
}
