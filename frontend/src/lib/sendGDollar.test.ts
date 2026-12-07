/**
 * "Send G$": the checks that keep a player from losing G$, and the transfer itself for email
 * (Magic) and browser wallets.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { decodeFunctionData, erc20Abi } from "viem";
import { CHECKSUM_MISMATCH, COMMA_IN_AMOUNT, checkAddress, checkSend, exactG, parseGAmount } from "./sendGDollar";

const ME = "0x00000000000000000000000000000000000000aa";
const FRIEND = "0x1111111111111111111111111111111111111111";
const G = (n: string) => parseGAmount(n)!;

describe("checkSend", () => {
  const base = { to: FRIEND, amount: "10", from: ME, balanceWei: G("100") };

  it("accepts a valid address and amount, and checksums the address", () => {
    const r = checkSend({ ...base, to: FRIEND.toLowerCase() });
    expect(r).toEqual({ ok: true, to: "0x1111111111111111111111111111111111111111", amountWei: G("10") });
  });

  it.each([
    ["", "Enter the wallet address"],
    ["0x1234", "isn't a valid wallet address"],
    ["hello", "isn't a valid wallet address"],
    ["0x0000000000000000000000000000000000000000", "zero address"],
    ["0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A", "G$ token contract"],
    ["0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6", "game contract"],
    [ME, "your own BlockSlide wallet"],
  ])("refuses the recipient %s", (to, msg) => {
    const r = checkSend({ ...base, to });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.field).toBe("to"); expect(r.message).toContain(msg); }
  });

  it.each([
    ["", "Enter an amount"], ["abc", "Enter an amount"], ["1.2.3", "Enter an amount"], ["-5", "Enter an amount"],
    ["0", "more than 0"], ["0.000", "more than 0"], ["100.0000000000000000001", "Enter an amount"], ["100.01", "more G$ than you have"],
  ])("refuses the amount %s", (amount, msg) => {
    const r = checkSend({ ...base, amount });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.field).toBe("amount"); expect(r.message).toContain(msg); }
  });

  it("allows sending the whole balance exactly, and amounts with a dot for decimals", () => {
    expect(checkSend({ ...base, amount: "100" }).ok).toBe(true);
    expect(checkSend({ ...base, amount: "12.5" })).toMatchObject({ ok: true, amountWei: G("12.5") });
    expect(checkSend({ ...base, amount: " 0.000001 " })).toMatchObject({ ok: true, amountWei: 10n ** 12n });
  });

  // "12,5" used to be read as 125 (commas were dropped as thousands separators): ten times the intent.
  it.each(["12,5", "1,000", "1,000.50", ",5", "5,", "0,1", "1,,0"])("refuses any amount with a comma: %s", (amount) => {
    const r = checkSend({ ...base, amount, balanceWei: G("100000") });
    expect(r).toEqual({ ok: false, field: "amount", message: "Use a dot for decimals, e.g. 12.5" });
  });

  it("the comma message is exactly the one asked for", () => {
    expect(COMMA_IN_AMOUNT).toBe("Use a dot for decimals, e.g. 12.5");
    expect(parseGAmount("12,5")).toBeNull(); // the parser alone never reads a comma either
  });
});

describe("checkAddress: letter case and the EIP-55 checksum", () => {
  // A real checksummed address (the G$ token) and its variants.
  const CHECKSUMMED = "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A";
  const LOWER = CHECKSUMMED.toLowerCase();

  it("accepts an all-lowercase address (no checksum to check) and returns it checksummed", () => {
    expect(checkAddress(LOWER)).toEqual({ ok: true, to: CHECKSUMMED });
  });

  it("accepts an address whose mixed case is a valid checksum", () => {
    expect(checkAddress(CHECKSUMMED)).toEqual({ ok: true, to: CHECKSUMMED });
    expect(checkAddress(`  ${CHECKSUMMED}\n`)).toEqual({ ok: true, to: CHECKSUMMED });
  });

  it("refuses mixed case with a bad checksum, with a clear message", () => {
    // One letter's case flipped: the kind of change a typo or a tampered copy makes.
    const i = CHECKSUMMED.indexOf("B", 2);
    const flipped = CHECKSUMMED.slice(0, i) + "b" + CHECKSUMMED.slice(i + 1);
    expect(checkAddress(flipped)).toEqual({ ok: false, message: CHECKSUM_MISMATCH });
    expect(CHECKSUM_MISMATCH).toMatch(/typo/);
    expect(CHECKSUM_MISMATCH).toMatch(/Copy it again/);
  });

  it("refuses an all-uppercase address: it is mixed case that fails the checksum", () => {
    expect(checkAddress("0x" + CHECKSUMMED.slice(2).toUpperCase())).toEqual({ ok: false, message: CHECKSUM_MISMATCH });
  });

  it("an address with no letters has nothing to checksum, so it is accepted", () => {
    expect(checkAddress(FRIEND)).toEqual({ ok: true, to: FRIEND });
  });

  it.each([
    ["", "Enter the wallet address"],
    ["0x" + "a".repeat(39), "isn't a valid wallet address"],
    ["0x" + "a".repeat(41), "isn't a valid wallet address"],
    ["0X" + LOWER.slice(2), "isn't a valid wallet address"],
    [LOWER.slice(2), "isn't a valid wallet address"],
    ["0x" + "g".repeat(40), "isn't a valid wallet address"],
  ])("refuses %s", (input, msg) => {
    const r = checkAddress(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(msg);
  });

  it("checkSend refuses a bad checksum on the address field, before any other check", () => {
    const bad = "0x62b8B11039FcfE5aB0C56E502b1C372A3d2a9c7A";
    expect(checkSend({ to: bad, amount: "10", from: ME, balanceWei: G("100") })).toEqual({ ok: false, field: "to", message: CHECKSUM_MISMATCH });
  });
});

describe("exactG: the confirm step's amount", () => {
  it.each([
    ["0.000001", "0.000001"], ["1000", "1000"], ["12.5", "12.5"], ["1234567.891011", "1234567.891011"],
    ["0.000000000000000001", "0.000000000000000001"],
  ])("%s G$ is shown as %s, with no rounding or grouping", (input, shown) => {
    expect(exactG(G(input))).toBe(shown);
  });
});

// ── The transfer ─────────────────────────────────────────────────────────

const writeContractAsync = vi.fn(async (_req: unknown) => "0xabc" as `0x${string}`);
const magicRequest = vi.fn(async (_req: { method: string; params: unknown[] }) => "0xmagic" as `0x${string}`);
const triggerNoGas = vi.fn();
let authType: "wagmi" | "magic" = "magic";
let receiptStatus: "success" | "reverted" = "success";

vi.mock("wagmi", () => ({ useWriteContract: () => ({ writeContractAsync }) }));
vi.mock("../hooks/useContractData", () => ({
  useContractAddress: () => ME,
  useContractPublicClient: () => ({
    waitForTransactionReceipt: async () => ({ status: receiptStatus }),
    estimateGas: async () => 60_000n,
    getGasPrice: async () => 25_000_000_000n,
  }),
}));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ authType, address: ME }) }));
vi.mock("../hooks/useSigner", () => ({ useSigner: () => ({ signer: { request: magicRequest }, isReady: true, error: null }) }));
vi.mock("../contexts/NoGasContext", () => ({ useNoGas: () => ({ triggerNoGas }) }));

import { useSendGDollar } from "../hooks/useSendGDollar";

function captureSend() {
  let out!: ReturnType<typeof useSendGDollar>;
  const Probe = () => { out = useSendGDollar(); return null; };
  renderToStaticMarkup(createElement(Probe));
  return out;
}

beforeEach(() => {
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  writeContractAsync.mockReset(); writeContractAsync.mockImplementation(async () => "0xabc");
  magicRequest.mockReset(); magicRequest.mockImplementation(async () => "0xmagic");
  triggerNoGas.mockClear();
  authType = "magic";
  receiptStatus = "success";
});

describe("sending G$", () => {
  it("email wallets: a G$ transfer through the Magic signer, with a gas margin", async () => {
    expect(await captureSend().send(FRIEND, G("25"))).toBe(true);
    expect(writeContractAsync).not.toHaveBeenCalled();
    const { method, params } = magicRequest.mock.calls[0][0];
    expect(method).toBe("eth_sendTransaction");
    const tx = params[0] as { from: string; to: string; data: `0x${string}`; gas: string; gasPrice: string };
    expect(tx.from).toBe(ME);
    expect(tx.to).toBe("0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A");
    expect(decodeFunctionData({ abi: erc20Abi, data: tx.data })).toEqual({ functionName: "transfer", args: [FRIEND, G("25")] });
    expect(BigInt(tx.gas)).toBe(72_000n);
    expect(BigInt(tx.gasPrice)).toBe(30_000_000_000n);
    expect((window.dispatchEvent as ReturnType<typeof vi.fn>)).toHaveBeenCalled();
  });

  it("browser wallets: the same transfer through wagmi, on Celo", async () => {
    authType = "wagmi";
    expect(await captureSend().send(FRIEND, G("1"))).toBe(true);
    expect(magicRequest).not.toHaveBeenCalled();
    expect(writeContractAsync.mock.calls[0][0]).toMatchObject({ functionName: "transfer", args: [FRIEND, G("1")], chainId: 42220 });
  });

  it("reports failure when the transfer reverts on-chain", async () => {
    receiptStatus = "reverted";
    expect(await captureSend().send(FRIEND, G("1"))).toBe(false);
  });

  it("no CELO for the fee: opens the gas top-up and sends nothing", async () => {
    magicRequest.mockImplementation(async () => { throw new Error("insufficient funds for gas * price + value"); });
    expect(await captureSend().send(FRIEND, G("1"))).toBe(false);
    expect(triggerNoGas).toHaveBeenCalled();
  });
});
