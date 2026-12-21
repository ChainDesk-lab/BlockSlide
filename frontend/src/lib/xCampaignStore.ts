/** Redis store for X campaign entries (server only). One hash of entries by wallet, one of post ids by wallet. */
import type { createClient } from "redis";

type Client = ReturnType<typeof createClient>;

export type EntryStatus = "pending" | "approved" | "rejected";

export interface XEntry {
  wallet: string;
  postUrl: string;
  statusId: string;
  /** Pathname of the private blob holding the screenshot. */
  screenshot: string;
  mime: "image/png" | "image/jpeg";
  status: EntryStatus;
  createdAt: number;
  decidedAt?: number;
  decidedBy?: string;
  /** Shown to the player when rejected. */
  reason?: string;
}

export const ENTRIES_KEY = "xcampaign:v1:entries";
export const POSTS_KEY = "xcampaign:v1:posts";

const parse = (raw: string | null | undefined): XEntry | null => {
  if (!raw) return null;
  try { return JSON.parse(raw) as XEntry; } catch { return null; }
};

export const getEntry = async (client: Client, wallet: string): Promise<XEntry | null> => parse(await client.hGet(ENTRIES_KEY, wallet));

export async function listEntries(client: Client): Promise<XEntry[]> {
  return Object.values(await client.hGetAll(ENTRIES_KEY)).map((v) => parse(v)).filter((e): e is XEntry => !!e)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Claims the wallet's one entry. False if it already has one. */
export async function claimEntry(client: Client, e: XEntry): Promise<boolean> {
  return (await client.hSetNX(ENTRIES_KEY, e.wallet, JSON.stringify(e))) === true;
}

/** Replaces a rejected entry (the only way a wallet sends again). False if the entry isn't rejected. */
export async function replaceRejected(client: Client, e: XEntry): Promise<boolean> {
  const cur = await getEntry(client, e.wallet);
  if (!cur || cur.status !== "rejected") return false;
  await client.hSet(ENTRIES_KEY, e.wallet, JSON.stringify(e));
  return true;
}

export const saveEntry = async (client: Client, e: XEntry): Promise<void> => { await client.hSet(ENTRIES_KEY, e.wallet, JSON.stringify(e)); };

/** Claims a post id for a wallet. False if another wallet has it. */
export async function claimPost(client: Client, statusId: string, wallet: string): Promise<boolean> {
  return (await client.hSetNX(POSTS_KEY, statusId, wallet)) === true;
}
export const postOwner = async (client: Client, statusId: string): Promise<string | null> => (await client.hGet(POSTS_KEY, statusId)) ?? null;
export const releasePost = async (client: Client, statusId: string): Promise<void> => { await client.hDel(POSTS_KEY, statusId); };
