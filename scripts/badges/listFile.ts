/**
 * Reads the reviewed wallet list that scripts/badges/race-root.ts and ubi-root.ts turn into a Merkle
 * root. LIST is either a plain JSON array of addresses or the file frontend/scripts/badge-lists.ts
 * writes for review ({ kind, wallets, ... }); `kind` must match what the script builds.
 */
import { readFileSync } from "node:fs";

export interface ListFile {
  kind?: "race" | "ubi";
  raceId?: number;
  title?: string;
  toBlock?: number;
  wallets: string[];
}

export function readListFile(path: string, kind: "race" | "ubi"): ListFile {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const file: ListFile = Array.isArray(raw) ? { wallets: raw as string[] } : (raw as ListFile);
  if (!Array.isArray(file.wallets) || !file.wallets.every((w) => typeof w === "string")) {
    throw new Error(`${path} must be a JSON array of addresses or a list file with a "wallets" array`);
  }
  if (file.kind && file.kind !== kind) throw new Error(`${path} is a ${file.kind} list, not a ${kind} list`);
  return file;
}
