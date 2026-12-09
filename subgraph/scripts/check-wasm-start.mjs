#!/usr/bin/env node
/**
 * Start-up check for the built mapping. Run after `graph build`:
 *
 *   node scripts/check-wasm-start.mjs [build/Game2048/Game2048.wasm]
 *
 * Why it exists: blockslide-leaderboard/3.0.0 stopped at the first event it indexed (SessionStarted,
 * block 69,635,473) with "Attempted to read past end of string content bytes chunk" in Player#save.
 * Its mapping set a module-level constant with a host call (`Address.fromString` → the host's
 * `typeConversion.stringToH160`). graph-node runs module-level initializers by calling `_start` on every
 * new instance, and it puts whatever a host call returns into memory it takes from the module's
 * `allocate` export, 10,000 bytes at a time (an arena). That initializer ran before `_start` had told
 * AssemblyScript's allocator where its heap begins (the stub runtime's `offset` was still 0), so the
 * arena landed at address 0, over the module's static data: its string literals, including Player's
 * field names. graph-node then wrote the event, block and transaction into that arena, and Player#save
 * passed store.set field names that had been overwritten.
 *
 * Matchstick can't catch this: in its test modules, matchstick-as's own initializers allocate first, so
 * the heap is set up before any host call.
 *
 * The checks:
 *   1. No host function runs during `_start`, so nothing can be allocated before the heap is set up.
 *   2. Replay of that first event through handleSessionStarted, with a host that allocates, writes the
 *      event and reads store.set's arguments the way graph-node does for apiVersion 0.0.9 (arenas from
 *      `allocate`, 20-byte object headers, strings read by their header length). The data is Celo's own
 *      block 69,635,473 and transaction 0x042dd43d…7873. Every field name must read back intact, and the
 *      saved Player must be the one the matchstick test expects.
 * The replay models graph-node's memory handling; it is not graph-node itself.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = process.argv[2] ?? fileURLToPath(new URL("../build/Game2048/Game2048.wasm", import.meta.url));
const BINARY = readFileSync(FILE);
const wasm = new WebAssembly.Module(BINARY);
const ARENA = 10_000; // graph-node's MIN_ARENA_SIZE

/** [first, end) of the module's static data: its active data segments (string literals and other constants). */
function staticData(buf) {
  let p = 8, lo = Infinity, hi = 0;
  const leb = () => { let r = 0, s = 0, b; do { b = buf[p++]; r |= (b & 0x7f) << s; s += 7; } while (b & 0x80); return r >>> 0; };
  while (p < buf.length) {
    const id = buf[p++], size = leb(), end = p + size;
    if (id === 11) {
      for (let n = leb(); n > 0; n--) {
        if (leb() !== 0 || buf[p++] !== 0x41) throw new Error("unexpected data segment form");
        const off = leb(); p++; // i32.const <off> end
        const len = leb(); p += len;
        lo = Math.min(lo, off); hi = Math.max(hi, off + len);
      }
    }
    p = end;
  }
  return [lo, hi];
}
const [DATA_START, DATA_END] = staticData(BINARY);

// ── The first event the subgraph indexes, as Celo returns it ───────────────────────────────
const EVENT = {
  address: "0xd551317265b9c4d1d453d399d8b8fa0b98d8ceb6",
  logIndex: 0n,
  transactionLogIndex: 0n,
  block: {
    hash: "0xc4fc907a28c210e1d76231fa453b0102636f31399ea75bdd346040198a8ed11a",
    parentHash: "0x6ed452bdbb0958a8ce292a682d797626bc1a78ee2eed72b6f711e20e5abc58dc",
    unclesHash: "0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347",
    author: "0x4200000000000000000000000000000000000011",
    stateRoot: "0xc78bdcd2aa1f1d861c25b046ece50d46e4c55a7e75227bbdc57aa8fc5b84115c",
    transactionsRoot: "0xe1c17a71a768816607e4d680325d2af52c123ee79844f31b11dba82045a54270",
    receiptsRoot: "0x97eaf56fa0bbfa70949af45212cc5ae9b31e9c157a1542aa691ae249c55ba356",
    number: 69_635_473n, gasUsed: 0xbf414n, gasLimit: 0x1c9c380n, timestamp: 1_781_536_231n,
    difficulty: 0n, totalDifficulty: 0n, size: 0xa3fn, baseFeePerGas: 0x2e90edd000n,
  },
  transaction: {
    hash: "0x042dd43de7ed51ec95fedacd8f84e6ec5ad1ad5af5e0414eabfb317ff0c27873",
    index: 2n,
    from: "0xcb6f72152db12546b21ef0dd5f614ca532531838",
    to: "0xd551317265b9c4d1d453d399d8b8fa0b98d8ceb6",
    value: 0n, gasLimit: 0x30d40n, gasPrice: 0x2f25f0c900n,
    input: "0x126717c2978d766f8a140a19e42a55fcede270f12569f119d1f3b4aa31e91445ba188d8f",
    nonce: 0xa2n,
  },
  player: "0xcb6f72152db12546b21ef0dd5f614ca532531838",
};

// ── A host that handles memory the way graph-node does ─────────────────────────────────────
const hexBytes = (h) => Uint8Array.from(h.slice(2).match(/../g) ?? [], (b) => parseInt(b, 16));
const toHex = (u8) => "0x" + Buffer.from(u8).toString("hex");
function signedLe(n) { // graph-node BigInt: minimal two's-complement little-endian (0 → [0])
  if (n === 0n) return Uint8Array.of(0);
  const out = [];
  let v = n;
  while (v > 0n) { out.push(Number(v & 0xffn)); v >>= 8n; }
  if (out[out.length - 1] & 0x80) out.push(0);
  return Uint8Array.from(out);
}
function fromSignedLe(u8) {
  let v = 0n;
  for (let i = u8.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(u8[i]);
  if (u8.length && u8[u8.length - 1] & 0x80) v -= 1n << BigInt(8 * u8.length);
  return v;
}
const u32s = (...xs) => { const b = new Uint8Array(4 * xs.length); const d = new DataView(b.buffer); xs.forEach((x, i) => d.setUint32(4 * i, x >>> 0, true)); return b; };

class GraphNodeHost {
  constructor() { this.arenaPtr = 0; this.arenaFree = 0; this.arenas = []; this.starting = false; this.startCalls = []; this.store = new Map(); this.current = null; }
  attach(instance) { this.ex = instance.exports; }
  get dv() { return new DataView(this.ex.memory.buffer); }
  get u8() { return new Uint8Array(this.ex.memory.buffer); }
  typeId(name) { return this.ex.id_of_type(this.ex[`TypeId.${name}`].value); }

  // AscHeap::raw_new: bump allocation inside arenas taken from the module's `allocate`.
  rawNew(bytes) {
    if (bytes.length > this.arenaFree) {
      const size = Math.max(bytes.length, ARENA);
      const p = this.ex.allocate(size) + 12; // `allocate` returns a block pointer; graph-node skips 12 bytes
      this.arenas.push({ start: p, end: p + size - 12, duringStart: this.starting });
      this.arenaPtr = p; this.arenaFree = size - 12;
    }
    const ptr = this.arenaPtr;
    this.u8.set(bytes, ptr);
    this.arenaPtr += bytes.length; this.arenaFree -= bytes.length;
    return ptr;
  }
  // AscPtr::alloc_obj (apiVersion >= 0.0.5): 20-byte header, then the content, padded to 16 overall.
  obj(type, content, rtSize = null) {
    const pad = (16 - ((20 + content.length) % 16)) % 16;
    const body = new Uint8Array(content.length + pad); body.set(content);
    const header = u32s(0, 0, 0, this.typeId(type), rtSize ?? body.length);
    const all = new Uint8Array(20 + body.length); all.set(header); all.set(body, 20);
    return this.rawNew(all) + 20;
  }
  str(s) { const b = Buffer.from(s, "utf16le"); return this.obj("String", b, b.length); }
  // ArrayBuffer (v0_0_5): content plus extra capacity up to the next power of two, header included, "as required by asc".
  buffer(b) {
    const total = 2 ** Math.ceil(Math.log2(20 + b.length));
    const content = new Uint8Array(total - 20); content.set(b);
    return this.obj("ArrayBuffer", content, b.length);
  }
  bytes(b) { const buf = this.buffer(b); return this.obj("Uint8Array", u32s(buf, buf, b.length)); }
  bigint(n) { return this.bytes(signedLe(n)); }
  array(type, ptrs) { const buf = this.buffer(u32s(...ptrs)); return this.obj(type, u32s(buf, buf, 4 * ptrs.length, ptrs.length)); }

  // How graph-node reads what the mapping passes it.
  readString(ptr, what) {
    if (!ptr) throw new Error(`null string pointer (${what})`);
    const len = this.dv.getUint32(ptr - 4, true);
    if (ptr + len > this.u8.length) throw new Error(`Heap access out of bounds. Offset: ${ptr}, Size: ${len} (${what})`);
    if (len % 2) throw new Error(`Attempted to read past end of string content bytes chunk (${what} at ${ptr}, header length ${len})`);
    return Buffer.from(this.u8.slice(ptr, ptr + len)).toString("utf16le");
  }
  readBytes(ptr) { const d = this.dv; const start = d.getUint32(ptr + 4, true), len = d.getUint32(ptr + 8, true); return this.u8.slice(start, start + len); }
  readArray(ptr) { const d = this.dv; const start = d.getUint32(ptr + 4, true), n = d.getUint32(ptr + 12, true); return Array.from({ length: n }, (_, i) => d.getUint32(start + 4 * i, true)); }
  readValue(ptr, key) {
    const d = this.dv; const kind = d.getUint32(ptr, true); const payload = d.getUint32(ptr + 8, true);
    switch (kind) {
      case 0: return this.readString(payload, `value of ${key}`);
      case 1: return d.getInt32(ptr + 8, true);
      case 3: return payload !== 0;
      case 4: return this.readArray(payload).map((p) => this.readValue(p, key));
      case 5: return null;
      case 6: return toHex(this.readBytes(payload));
      case 7: return fromSignedLe(this.readBytes(payload)).toString();
      default: throw new Error(`value kind ${kind} for ${key} not modelled`);
    }
  }
  readEntity(ptr) {
    const out = {};
    for (const e of this.readArray(this.dv.getUint32(ptr, true))) {
      const key = this.readString(this.dv.getUint32(e, true), "a field name");
      out[key] = this.readValue(this.dv.getUint32(e + 4, true), key);
    }
    return out;
  }

  imports() {
    const host = this;
    const wrap = (name, fn) => (...args) => {
      if (host.starting) host.startCalls.push(name);
      host.current = name;
      try { return fn(...args); } catch (e) { host.failedIn ??= name; throw e; } finally { host.current = null; }
    };
    const fns = {
      "env.abort": (m, f, l, c) => { throw new Error(`abort: ${m ? host.readString(m, "message") : ""} at ${f ? host.readString(f, "file") : "?"}:${l}:${c}`); },
      "conversion.typeConversion.stringToH160": (p) => host.bytes(hexBytes(host.readString(p, "address string"))),
      "conversion.typeConversion.bytesToHex": (p) => host.str(toHex(host.readBytes(p))),
      "conversion.typeConversion.bigIntToString": (p) => host.str(fromSignedLe(host.readBytes(p)).toString()),
      "numbers.bigInt.plus": (a, b) => host.bigint(fromSignedLe(host.readBytes(a)) + fromSignedLe(host.readBytes(b))),
      "index.store.get": (t, id) => {
        const key = `${host.readString(t, "entity type")}:${host.readString(id, "entity id")}`;
        if (host.store.has(key)) throw new Error("store.get of an existing entity is not modelled (one event only)");
        return 0;
      },
      "index.store.set": (t, id, data) => {
        const type = host.readString(t, "entity type"), key = host.readString(id, "entity id");
        host.store.set(`${type}:${key}`, host.readEntity(data));
      },
    };
    const imports = {};
    for (const { module, name, kind } of WebAssembly.Module.imports(wasm)) {
      if (kind !== "function") continue;
      const full = `${module}.${name}`;
      (imports[module] ??= {})[name] = wrap(full, fns[full] ?? (() => { throw new Error(`host function ${full} not modelled`); }));
    }
    return imports;
  }

  // graph-node's ToAscObj order for an ethereum event (apiVersion 0.0.7+), no receipt.
  writeEvent(ev) {
    const b = ev.block, t = ev.transaction;
    const address = this.bytes(hexBytes(ev.address));
    const logIndex = this.bigint(ev.logIndex), txLogIndex = this.bigint(ev.transactionLogIndex);
    // AscEthereumBlock_0_0_6: the optional size and base fee are converted before the other fields.
    const size = this.bigint(b.size), baseFee = this.bigint(b.baseFeePerGas);
    const blockFields = [
      this.bytes(hexBytes(b.hash)), this.bytes(hexBytes(b.parentHash)), this.bytes(hexBytes(b.unclesHash)), this.bytes(hexBytes(b.author)),
      this.bytes(hexBytes(b.stateRoot)), this.bytes(hexBytes(b.transactionsRoot)), this.bytes(hexBytes(b.receiptsRoot)),
      this.bigint(b.number), this.bigint(b.gasUsed), this.bigint(b.gasLimit), this.bigint(b.timestamp), this.bigint(b.difficulty),
      this.bigint(b.totalDifficulty), size, baseFee,
    ];
    const block = this.obj("EthereumBlock", u32s(...blockFields));
    const txFields = [
      this.bytes(hexBytes(t.hash)), this.bigint(t.index), this.bytes(hexBytes(t.from)), this.bytes(hexBytes(t.to)), this.bigint(t.value),
      this.bigint(t.gasLimit), this.bigint(t.gasPrice), this.bytes(hexBytes(t.input)), this.bigint(t.nonce),
    ];
    const tx = this.obj("EthereumTransaction", u32s(...txFields));
    const name = this.str("player");
    const playerBytes = this.bytes(hexBytes(ev.player));
    const value = this.obj("EthereumValue", u32s(0 /* ADDRESS */, 0, playerBytes, 0));
    const param = this.obj("EventParam", u32s(name, value));
    const params = this.array("ArrayEventParam", [param]);
    return this.obj("EthereumEvent", u32s(address, logIndex, txLogIndex, 0 /* logType */, block, tx, params, 0 /* receipt */));
  }
}

// ── 1. Host calls during _start ─────────────────────────────────────────────────────────────
const results = [];
const check = (ok, what, detail) => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `\n      ${detail}` : ""}`); };

// Where the heap starts once `_start` has run (from an instance whose host calls allocate nothing).
const probe = new WebAssembly.Instance(wasm, Object.fromEntries(
  Object.entries(new GraphNodeHost().imports()).map(([m, fns]) => [m, Object.fromEntries(Object.keys(fns).map((n) => [n, () => 0]))])));
probe.exports._start();
const heapStart = probe.exports.allocate(0);
const pristine = new Uint8Array(probe.exports.memory.buffer).slice(0, heapStart);

const host = new GraphNodeHost();
const instance = new WebAssembly.Instance(wasm, host.imports());
host.attach(instance);
host.starting = true;
let startError = null;
try { instance.exports._start(); } catch (e) { startError = e; }
host.starting = false;
const early = host.arenas.filter((a) => a.duringStart && a.start < DATA_END);
check(!startError && host.startCalls.length === 0, "no host function runs during _start",
  startError ? `_start threw: ${startError.message}`
    : host.startCalls.length
      ? `called ${[...new Set(host.startCalls)].join(", ")}; graph-node's arena lands at ${early.map((a) => `${a.start}–${a.end}`).join(", ")}, over the static data at ${DATA_START}–${DATA_END}`
      : `static data ${DATA_START}–${DATA_END}; the heap starts at ${heapStart}`);

// ── 2. Replay the first indexed event ──────────────────────────────────────────────────────
const FIELDS = ["id", "xp", "bestScore", "gamesStarted", "gamesPlayed", "isVerified", "firstSeen", "lastUpdated", "totalGEarned", "totalGSpent",
  "lastShieldCount", "referralCount", "undoCreditsPurchased", "cosmeticsOwned", "totalUbiContributed", "ubiContributionCount", "totalUbiUnverified", "ubiUnverifiedCount"];
let saved = null, replayError = null;
if (!startError) {
  try {
    const ev = host.writeEvent(EVENT);
    instance.exports.handleSessionStarted(ev);
    saved = host.store.get(`Player:${EVENT.player}`) ?? null;
  } catch (e) { replayError = e; }
}
// Which of Player's field-name literals graph-node's writes landed on (compared with a fresh instance).
const before = Buffer.from(pristine.buffer, pristine.byteOffset, pristine.length);
const after = Buffer.from(instance.exports.memory.buffer);
const literal = (s) => { // address of the static string literal s (header length + UTF-16 content), or -1
  const b = Buffer.from(s, "utf16le");
  for (let i = 20; i + b.length <= before.length; i += 4) if (before.readUInt32LE(i - 4) === b.length && before.subarray(i, i + b.length).equals(b)) return i;
  return -1;
};
const clobbered = ["Player", ...FIELDS].filter((f) => {
  const p = literal(f);
  return p >= 0 && !after.subarray(p - 4, p + 2 * f.length).equals(before.subarray(p - 4, p + 2 * f.length));
});
const where = replayError ? (replayError.stack.match(/at (\S+#\S+|src\/\S+|generated\/\S+)/g) ?? []).slice(0, 3).map((s) => s.slice(3)).join(" ← ") : "";
check(!replayError && saved !== null, "replay: SessionStarted at block 69,635,473 (Soso) is handled and the Player is saved",
  replayError ? `${replayError.message}${host.failedIn ? ` (host ${host.failedIn})` : ""}${where ? `, at ${where}` : ""}` : `${Object.keys(saved).length} fields`);
check(clobbered.length === 0, "replay: no string literal the save uses was overwritten by host writes",
  clobbered.length ? `overwritten: ${clobbered.map((f) => `"${f}"`).join(", ")}` : "");
if (saved) {
  const want = { id: EVENT.player, gamesStarted: 1, gamesPlayed: 0, xp: "0", firstSeen: "1781536231", lastUpdated: "1781536231", cosmeticsOwned: [] };
  const bad = Object.entries(want).filter(([k, v]) => JSON.stringify(saved[k]) !== JSON.stringify(v));
  const missing = FIELDS.filter((f) => !(f in saved));
  check(bad.length === 0 && missing.length === 0, "replay: the saved Player has every field and the expected values",
    bad.length || missing.length ? `wrong ${bad.map(([k]) => `${k}=${JSON.stringify(saved[k])}`).join(", ")} missing ${missing.join(", ")}` : JSON.stringify(saved));
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `\nSTART CHECK FAILED: ${failed} of ${results.length} (${FILE})` : `\nSTART CHECK PASSED: ${results.length} of ${results.length}`);
process.exit(failed ? 1 : 0);
