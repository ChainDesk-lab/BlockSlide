/**
 * Browser side of withdrawal tracking: tells the server about a Send G$ the app made, so the ledger
 * can check it on Celo and count it (app/api/ledger/withdrawals). Fire-and-forget: a failure here
 * never affects the send itself. One retry if the server couldn't read the chain.
 */
export interface SendReport { txHash: `0x${string}`; from: string; to: string; amountWei: bigint }

export function reportSend(r: SendReport, fetchImpl: typeof fetch = fetch, retryMs = 15_000): Promise<number | null> {
  const body = JSON.stringify({ txHash: r.txHash, from: r.from, to: r.to, amountWei: r.amountWei.toString() });
  const post = () => fetchImpl("/api/ledger/withdrawals", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true })
    .then((res) => res.status)
    .catch(() => null);
  return post().then((status) =>
    status === null || status === 503 ? new Promise<number | null>((resolve) => setTimeout(() => resolve(post()), retryMs)) : status);
}
