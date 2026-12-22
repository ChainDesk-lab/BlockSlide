/**
 * Caches list results on disk, so a rerun of the reconcile script reuses them. Only used by the
 * local script; the app never writes to disk. Keyed by the exact query, so a changed window misses.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TxRow, TxAction } from "./etherscan";
import type { TxReader } from "./engine";

export class CachingReader implements TxReader {
  hits = 0;
  misses = 0;
  constructor(private readonly inner: TxReader & { readonly callCount: number }, private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  /** API calls made through this reader (cache hits make none). */
  get apiCalls(): number { return this.inner.callCount; }

  async list(action: TxAction, address: string, from: number, to: number): Promise<TxRow[]> {
    const file = join(this.dir, `${action}-${address}-${from}-${to}.json`);
    if (existsSync(file)) {
      this.hits++;
      return JSON.parse(readFileSync(file, "utf8")) as TxRow[];
    }
    const rows = await this.inner.list(action, address, from, to);
    this.misses++;
    writeFileSync(file, JSON.stringify(rows));
    return rows;
  }
}
