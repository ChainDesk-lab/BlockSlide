/**
 * "Send G$": the checks that keep a player from losing G$, and the transfer itself for email
 * (Magic) and browser wallets.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { decodeFunctionData, erc20Abi, formatUnits, parseUnits } from "viem";
import {
  CHECKSUM_TYPO, checkSend, formatG, hasSentTo, isContractAddress, markSentTo, parseGAmount, sentMessage,
} from "./sendGDollar";
import { SEND_G_BLOCKED_RECIPIENTS } from "./constants";

const ME = "0x00000000000000000000000000000000000000aa";
const FRIEND = "0x1111111111111111111111111111111111111111";
/** EIP-55's own example of a correctly checksummed, mixed-case address. */
const VALID = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const G = (n: string) => {
  const r = parseGAmount(n);
  if (!r.ok) throw new Error(`${n}: ${r.message}`);
  return r.wei;
};
const wei = (n: string) => parseUnits(n, 18);

describe("the recipient address", () => {
  const to = (address: string) => checkSend({ to: address, amount: "1", from: ME, balanceWei: G("100") });
  const refusal = (address: string) => {
    const r = to(address);
    return r.ok ? null : { field: r.field, message: r.message };
  };

  it("accepts a correctly checksummed address", () => {
    expect(to(VALID)).toEqual({ ok: true, to: VALID, amountWei: wei("1") });
  });

  it("accepts all lower case and all upper case, which carry no checksum, and returns the checksummed form", () => {
    expect(to(VALID.toLowerCase())).toMatchObject({ ok: true, to: VALID });
    expect(to(`0x${VALID.slice(2).toUpperCase()}`)).toMatchObject({ ok: true, to: VALID });
  });

  it("trims spaces and line breaks around a pasted address", () => {
    expect(to(`  ${VALID}\n`)).toMatchObject({ ok: true, to: VALID });
  });

  it.each([
    ["one character changed", "0x5aAeb6054F3E94C9b9A09f33669435E7Ef1BeAed"],
    ["one capital flipped", "0x5aAeb6053f3E94C9b9A09f33669435E7Ef1BeAed"],
    // As written in the request for this change: the A of "A0ED" should be lower case.
    ["the GoodDollar identity address with one wrong capital", "0xC361A6E67822A0EDc17D899227dd9FC50BD62F42"],
  ])("refuses an address with %s: its capital letters don't match", (_, address) => {
    expect(refusal(address)).toEqual({ field: "to", message: CHECKSUM_TYPO });
    expect(CHECKSUM_TYPO).toBe("This address has a typo: its capital letters don't match. Copy it again from the wallet you're sending to.");
  });

  it.each([
    ["a space", "0x5aAeb6053F3E94C9b9A09f3 3669435E7Ef1BeAed", "has a space in it"],
    ["a zero-width space", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1B​eAed", "hidden or look-alike character"],
    ["a zero-width space in place of a character", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1B​Aed", "hidden or look-alike character"],
    ["a zero-width space at the end, which trim() keeps", `${VALID}​`, "hidden or look-alike character"],
    ["a Cyrillic а in place of a", "0x5аAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", "hidden or look-alike character"],
    ["a no-break space", "0x5aAeb6053F3E94C9b9A09f3 3669435E7Ef1BeAed", "hidden or look-alike character"],
  ])("refuses an address with %s", (_, address, message) => {
    const r = refusal(address);
    expect(r?.field).toBe("to");
    expect(r?.message).toContain(message);
  });

  it.each([
    ["", "Enter the wallet address"],
    ["0x1234", "isn't a valid wallet address"],
    ["hello", "isn't a valid wallet address"],
    [VALID.slice(2), "isn't a valid wallet address"],
    [`0X${VALID.slice(2)}`, "isn't a valid wallet address"],
    ["0x0000000000000000000000000000000000000000", "zero address"],
    ["0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A", "G$ token contract"],
    ["0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6", "game contract"],
    ["0xC361A6E67822a0EDc17D899227dd9FC50BD62F42", "GoodDollar identity contract"],
    ["0xc361a6e67822a0edc17d899227dd9fc50bd62f42", "GoodDollar identity contract"],
    ["0x4F93Fa058b03953C851eFaA2e4FC5C34afDFAb84", "GoodDollar faucet"],
    ["0x4f93fa058b03953c851efaa2e4fc5c34afdfab84", "GoodDollar faucet"],
    [ME, "your own BlockSlide wallet"],
  ])("refuses the recipient %s", (address, message) => {
    const r = refusal(address);
    expect(r?.field).toBe("to");
    expect(r?.message).toContain(message);
  });

  it("keeps the blocked list in constants: G$, the game, and GoodDollar's identity and faucet on Celo", () => {
    expect(Object.keys(SEND_G_BLOCKED_RECIPIENTS).sort()).toEqual([
      "0x4f93fa058b03953c851efaa2e4fc5c34afdfab84", // GoodDollar faucet ("production-celo" Faucet)
      "0x62b8b11039fcfe5ab0c56e502b1c372a3d2a9c7a", // G$ token
      "0xc361a6e67822a0edc17d899227dd9fc50bd62f42", // GoodDollar identity ("production-celo" Identity)
      "0xd551317265b9c4d1d453d399d8b8fa0b98d8ceb6", // BlockSlide game (proxy)
    ]);
  });
});

describe("the amount", () => {
  it("refuses 1,000, which could mean a thousand or one, and asks which", () => {
    expect(parseGAmount("1,000")).toEqual({
      ok: false, message: "Did you mean 1000 or 1.000? Type the amount without a comma, like 1000 or 1.5.",
    });
    expect(parseGAmount("12,500")).toEqual({
      ok: false, message: "Did you mean 12500 or 12.500? Type the amount without a comma, like 1000 or 1.5.",
    });
  });

  it.each([
    ["12,5", "12.5"], ["0,25", "0.25"], ["1,5000", "1.5"], ["7,123456789012345678", "7.123456789012345678"],
  ])("reads %s as a decimal comma: %s", (typed, same) => {
    expect(parseGAmount(typed)).toEqual({ ok: true, wei: wei(same) });
  });

  it.each([
    ["12", "12"], ["12.5", "12.5"], [" 3.25 ", "3.25"], ["0.000000000000000001", "0.000000000000000001"],
  ])("reads %s", (typed, same) => {
    expect(parseGAmount(typed)).toEqual({ ok: true, wei: wei(same) });
  });

  it.each([
    ["1,000.50", "without a comma"],
    ["1.2.3", "Enter an amount"],
    ["1,2,3", "without a comma"],
    ["1e3", "Enter an amount"],
    ["-5", "Enter an amount"],
    [".5", "Enter an amount"],
    ["5.", "Enter an amount"],
    ["1 000", "Enter an amount"],
    ["", "Enter an amount"],
    ["abc", "Enter an amount"],
    ["1.0000000000000000001", "at most 18 decimal places"],
    ["1,0000000000000000001", "at most 18 decimal places"],
  ])("refuses %s", (typed, message) => {
    const r = parseGAmount(typed);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(message);
  });

  it("Max fills the exact balance, which parses back to every wei of it, and all of it can be sent", () => {
    for (const balanceWei of [1234567890123456789012n, 1n, 250n * 10n ** 18n, 10n ** 18n + 1n]) {
      const balance = formatUnits(balanceWei, 18); // what the wallet menu passes, and what Max types in
      expect(parseGAmount(balance)).toEqual({ ok: true, wei: balanceWei });
      expect(checkSend({ to: FRIEND, amount: balance, from: ME, balanceWei })).toEqual({ ok: true, to: FRIEND, amountWei: balanceWei });
    }
  });

  it.each([
    ["0", "more than 0"], ["0.000", "more than 0"], ["100.01", "more G$ than you have"],
  ])("refuses sending %s from a balance of 100", (amount, message) => {
    const r = checkSend({ to: FRIEND, amount, from: ME, balanceWei: G("100") });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.field).toBe("amount"); expect(r.message).toContain(message); }
  });

  it("shows what was understood, exactly: the '= 12.5 G$' line under the field", () => {
    expect(formatG(G("12,5"))).toBe("12.5");
    expect(formatG(G("1.000"))).toBe("1");
    expect(formatG(G("1000"))).toBe("1000");
    expect(formatG(G("0.000001"))).toBe("0.000001");
  });
});

describe("is the recipient a contract?", () => {
  const reader = (getCode: () => Promise<`0x${string}` | undefined>) => ({ getCode: vi.fn(getCode) });

  it("yes, when the address has code", async () => {
    const client = reader(async () => "0x608060405234801561001057600080fd5b50");
    expect(await isContractAddress(client, VALID)).toBe(true);
    expect(client.getCode).toHaveBeenCalledWith({ address: VALID });
  });

  it("no, for a plain wallet, or a wallet delegated under EIP-7702", async () => {
    expect(await isContractAddress(reader(async () => undefined), VALID)).toBe(false);
    expect(await isContractAddress(reader(async () => "0x"), VALID)).toBe(false);
    expect(await isContractAddress(reader(async () => `0xef0100${"ab".repeat(20)}`), VALID)).toBe(false);
  });

  it("unknown (null) when the code can't be read, without throwing", async () => {
    expect(await isContractAddress(reader(async () => { throw new Error("rpc down"); }), VALID)).toBeNull();
    expect(await isContractAddress(undefined, VALID)).toBeNull();
  });

  describe("with a slow RPC", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("gives up after 3 s", async () => {
      let settled = false;
      const pending = isContractAddress(reader(() => new Promise(() => {})), VALID).finally(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(2_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBeNull();
    });
  });
});

describe("after a send", () => {
  it("says what was sent and to whom", () => {
    expect(sentMessage(VALID, G("12.5"))).toBe("Sent 12.5 G$ to 0x5aAe…eAed");
  });

  it("remembers, for this session, the addresses already sent to, whatever their case", () => {
    const paid = "0x3333333333333333333333333333333333333333";
    expect(hasSentTo(paid)).toBe(false);
    markSentTo(paid.toUpperCase().replace("0X", "0x"));
    expect(hasSentTo(paid)).toBe(true);
  });
});

// ── The transfer ─────────────────────────────────────────────────────────

const writeContractAsync = vi.fn(async (_req: unknown) => "0xabc" as `0x${string}`);
const magicRequest = vi.fn(async (_req: { method: string; params: unknown[] }) => "0xmagic" as `0x${string}`);
const triggerNoGas = vi.fn();
let authType: "minipay" | "magic" = "magic";
let receiptStatus: "success" | "reverted" = "success";
const celoClient = () => ({
  waitForTransactionReceipt: async () => ({ status: receiptStatus }),
  estimateGas: async () => 60_000n,
  getGasPrice: async () => 25_000_000_000n,
});

vi.mock("wagmi", () => ({ useWriteContract: () => ({ writeContractAsync }) }));
vi.mock("../hooks/useContractData", () => ({
  useContractAddress: () => ME,
  useContractPublicClient: () => celoClient(),
}));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ authType, address: ME }) }));
vi.mock("../hooks/useSigner", () => ({ useSigner: () => ({ signer: { request: magicRequest }, isReady: true, error: null }) }));
vi.mock("../contexts/NoGasContext", () => ({ useNoGas: () => ({ triggerNoGas }) }));

import { transferG, useSendGDollar, type SendDeps, type SendStatus } from "../hooks/useSendGDollar";

function captureSend() {
  let out!: ReturnType<typeof useSendGDollar>;
  const Probe = () => { out = useSendGDollar(); return null; };
  renderToStaticMarkup(createElement(Probe));
  return out;
}

const deps = (over: Partial<SendDeps> = {}): SendDeps => ({
  address: ME,
  publicClient: celoClient() as unknown as SendDeps["publicClient"],
  authType,
  signer: { request: magicRequest },
  writeContractAsync: writeContractAsync as unknown as SendDeps["writeContractAsync"],
  triggerNoGas,
  ...over,
});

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
    authType = "minipay";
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

describe("one send at a time", () => {
  it.each(["magic", "minipay"] as const)("%s: two sends at once make one transfer", async (kind) => {
    authType = kind;
    const { send } = captureSend();
    expect(await Promise.all([send(FRIEND, G("5")), send(FRIEND, G("5"))])).toEqual([true, false]);
    expect(kind === "magic" ? magicRequest : writeContractAsync).toHaveBeenCalledTimes(1);
  });

  it("a second click while the wallet is still asking sends nothing", async () => {
    let approve!: (hash: `0x${string}`) => void;
    magicRequest.mockImplementationOnce(() => new Promise((resolve) => { approve = resolve; }));
    const { send } = captureSend();
    const first = send(FRIEND, G("5"));
    await vi.waitFor(() => expect(magicRequest).toHaveBeenCalledTimes(1));
    expect(await send(FRIEND, G("5"))).toBe(false);
    approve("0xmagic");
    expect(await first).toBe(true);
    expect(magicRequest).toHaveBeenCalledTimes(1);
  });

  it("the lock is released when a send ends, whether it went through or not", async () => {
    const { send } = captureSend();
    magicRequest.mockImplementationOnce(async () => { throw new Error("boom"); });
    expect(await send(FRIEND, G("1"))).toBe(false);
    expect(await send(FRIEND, G("1"))).toBe(true);
    expect(await send(FRIEND, G("1"))).toBe(true);
    expect(magicRequest).toHaveBeenCalledTimes(3);
  });
});

describe("the done state", () => {
  it("keeps who was paid and exactly how much", async () => {
    const steps: SendStatus[] = [];
    expect(await transferG(deps(), FRIEND, G("12.5"), (s) => steps.push(s))).toBe(true);
    expect(steps.map((s) => s.phase)).toEqual(["signing", "confirming", "done"]);
    expect(steps.at(-1)).toEqual({ phase: "done", hash: "0xmagic", to: FRIEND, amountWei: G("12.5") });
  });

  it("after Max: the whole balance, to the wei", async () => {
    const balanceWei = 1234567890123456789012n;
    const check = checkSend({ to: FRIEND, amount: formatUnits(balanceWei, 18), from: ME, balanceWei });
    if (!check.ok) throw new Error(check.message);
    const steps: SendStatus[] = [];
    await transferG(deps({ authType: "minipay" }), check.to, check.amountWei, (s) => steps.push(s));
    expect(writeContractAsync.mock.calls[0][0]).toMatchObject({ args: [FRIEND, balanceWei] });
    expect(steps.at(-1)).toEqual({ phase: "done", hash: "0xabc", to: FRIEND, amountWei: balanceWei });
    expect(sentMessage(FRIEND, balanceWei)).toBe("Sent 1234.567890123456789012 G$ to 0x1111…1111");
  });

  it("an address counts as sent to only once a transfer to it confirms", async () => {
    const paid = "0x4444444444444444444444444444444444444444";
    receiptStatus = "reverted";
    expect(await transferG(deps(), paid, G("1"), () => {})).toBe(false);
    expect(hasSentTo(paid)).toBe(false);
    receiptStatus = "success";
    expect(await transferG(deps(), paid, G("1"), () => {})).toBe(true);
    expect(hasSentTo(paid)).toBe(true);
  });
});
