/**
 * The G$ price in US dollars from CoinMarketCap (GoodDollar, CMC id 6961), for showing what a dollar prize
 * is worth in G$ today. Prizes are paid at the CoinMarketCap rate on payout day, so the page labels this as
 * today's estimate. Needs CMC_API_KEY (a CoinMarketCap API key, server only); without it, or if the API
 * fails, the price is unavailable and the page shows dollars only.
 */
export const CMC_GOODDOLLAR_ID = 6961;
const URL = `https://pro-api.coinmarketcap.com/v2/cryptocurrency/quotes/latest?id=${CMC_GOODDOLLAR_ID}&convert=USD`;

export interface GdPrice { usdPerG: number; source: "coinmarketcap"; at: string }

/** data[id] is an object for an id query (an array for symbol queries); both are accepted. */
export function parseCmcQuote(body: unknown): number | null {
  const data = (body as { data?: Record<string, unknown> } | null)?.data;
  const entry = data?.[String(CMC_GOODDOLLAR_ID)];
  const one = (Array.isArray(entry) ? entry[0] : entry) as { quote?: { USD?: { price?: unknown } } } | undefined;
  const price = one?.quote?.USD?.price;
  return typeof price === "number" && Number.isFinite(price) && price > 0 ? price : null;
}

export async function fetchGdPrice(key = process.env.CMC_API_KEY?.trim()): Promise<GdPrice | "not_configured" | null> {
  if (!key) return "not_configured";
  try {
    const res = await fetch(URL, { headers: { "X-CMC_PRO_API_KEY": key, Accept: "application/json" }, signal: AbortSignal.timeout(8_000), cache: "no-store" });
    if (!res.ok) return null;
    const usdPerG = parseCmcQuote(await res.json());
    return usdPerG ? { usdPerG, source: "coinmarketcap", at: new Date().toISOString() } : null;
  } catch {
    return null;
  }
}

/** Whole G$ for a dollar amount at `usdPerG`, rounded to the nearest G$. */
export const gForUsd = (usd: number, usdPerG: number) => Math.round(usd / usdPerG);
