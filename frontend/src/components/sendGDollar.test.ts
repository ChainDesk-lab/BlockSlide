/**
 * "Send G$" on screen: the off switch (NEXT_PUBLIC_SEND_GDOLLAR_ENABLED) and the confirm step that
 * shows the full recipient address and the exact amount before the wallet is asked to sign.
 * Components are rendered to static markup; the wallet, auth and balance hooks are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const ME = "0x00000000000000000000000000000000000000aa";
const FRIEND = "0x1111111111111111111111111111111111111111";
const writeContractAsync = vi.fn(async (_req: unknown) => "0xabc" as `0x${string}`);
const magicRequest = vi.fn(async (_req: unknown) => "0xmagic" as `0x${string}`);

vi.mock("wagmi", () => ({ useWriteContract: () => ({ writeContractAsync }) }));
vi.mock("../hooks/useContractData", () => ({
  useContractAddress: () => ME,
  useContractPublicClient: () => ({
    waitForTransactionReceipt: async () => ({ status: "success" }),
    estimateGas: async () => 60_000n,
    getGasPrice: async () => 25_000_000_000n,
    getBalance: async () => 0n,
  }),
}));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ authType: "magic", address: ME, logout: async () => {} }) }));
vi.mock("../contexts/AuthSelectionContext", () => ({ useAuthSelection: () => ({ setSelectedAuth: () => {} }) }));
vi.mock("../hooks/useGDollarBalance", () => ({ useGDollarBalance: () => ({ balance: "250", refetch: async () => {} }) }));
vi.mock("../hooks/useSigner", () => ({ useSigner: () => ({ signer: { request: magicRequest }, isReady: true, error: null }) }));
vi.mock("../contexts/NoGasContext", () => ({ useNoGas: () => ({ triggerNoGas: () => {} }) }));

/** Loads the send modules fresh with NEXT_PUBLIC_SEND_GDOLLAR_ENABLED set to `value` (undefined = unset). */
async function load(value: string | undefined) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_SEND_GDOLLAR_ENABLED", value);
  const [constants, wallet, modal, hook] = await Promise.all([
    import("../lib/constants"),
    import("./WalletButton"),
    import("./SendGDollarModal"),
    import("../hooks/useSendGDollar"),
  ]);
  return { constants, wallet, modal, hook };
}

beforeEach(() => {
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  writeContractAsync.mockClear();
  magicRequest.mockClear();
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("the off switch: NEXT_PUBLIC_SEND_GDOLLAR_ENABLED", () => {
  it("is on unless it says false, 0, off or no (any case, any spacing)", async () => {
    const { sendGDollarSwitch } = (await load(undefined)).constants;
    for (const v of [undefined, "", "true", "TRUE", "1", "yes", "on", "anything"]) expect(sendGDollarSwitch(v), String(v)).toBe(true);
    for (const v of ["false", "FALSE", " False ", "0", "off", "OFF", "no", "No"]) expect(sendGDollarSwitch(v), v).toBe(false);
  });

  it("defaults to on when the variable isn't set", async () => {
    expect((await load(undefined)).constants.SEND_GDOLLAR_ENABLED).toBe(true);
  });

  it("on: the wallet menu shows the Send G$ button and no pause notice", async () => {
    const { wallet } = await load("true");
    const html = renderToStaticMarkup(createElement(wallet.SendGDollarEntry, { balance: "250", onOpen: () => {} }));
    expect(html).toContain("Send G$");
    expect(html).not.toContain("Sending is paused");
  });

  it("off: the wallet menu hides Send G$ and says sending is paused for maintenance", async () => {
    const { wallet } = await load("false");
    const html = renderToStaticMarkup(createElement(wallet.SendGDollarEntry, { balance: "250", onOpen: () => {} }));
    expect(html).not.toContain("Send G$");
    expect(html).not.toContain("<button");
    expect(html).toContain("Sending is paused for maintenance");
  });

  it("off: the send window, if it is ever opened, shows only the pause notice and no form", async () => {
    const { modal } = await load("false");
    const html = renderToStaticMarkup(createElement(modal.default, { balance: "250", onClose: () => {} }));
    expect(html).toContain("Sending is paused for maintenance");
    expect(html).not.toContain("send-g-to");
    expect(html).not.toContain("Review");
    expect(html).not.toContain("Confirm and send");
  });

  it("off: the send itself refuses, so nothing reaches the wallet even if the UI is bypassed", async () => {
    const { hook } = await load("false");
    let out!: ReturnType<typeof hook.useSendGDollar>;
    const Probe = () => { out = hook.useSendGDollar(); return null; };
    renderToStaticMarkup(createElement(Probe));
    expect(await out.send(FRIEND as `0x${string}`, 10n ** 18n)).toBe(false);
    expect(magicRequest).not.toHaveBeenCalled();
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it("on: the same send goes through to the wallet", async () => {
    const { hook } = await load("true");
    let out!: ReturnType<typeof hook.useSendGDollar>;
    const Probe = () => { out = hook.useSendGDollar(); return null; };
    renderToStaticMarkup(createElement(Probe));
    expect(await out.send(FRIEND as `0x${string}`, 10n ** 18n)).toBe(true);
    expect(magicRequest).toHaveBeenCalledTimes(1);
  });
});

describe("the confirm step", () => {
  const TO = "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A" as const;
  const render = async (amountWei: bigint, status: { phase: string; message?: string; hash?: `0x${string}` } = { phase: "idle" }) => {
    const { modal } = await load("true");
    return renderToStaticMarkup(createElement(modal.SendConfirmation, {
      to: TO, amountWei, status: status as never, onSend: () => {}, onBack: () => {},
    }));
  };

  it("shows the full recipient address, not a shortened one", async () => {
    const html = await render(10n ** 18n);
    expect(html).toContain(`<code class="send-g__full-address">${TO}</code>`);
    expect(html).not.toContain("…");
  });

  it.each([
    [10n ** 12n, "0.000001 G$"],
    [1000n * 10n ** 18n, "1000 G$"],
    [125n * 10n ** 17n, "12.5 G$"],
    [1n, "0.000000000000000001 G$"],
  ])("shows the exact amount (%s wei as %s)", async (wei, shown) => {
    expect(await render(wei)).toContain(`<strong>${shown}</strong>`);
  });

  it("signing happens only from here: the button says Confirm and send, with a Back option", async () => {
    const html = await render(10n ** 18n);
    expect(html).toContain("Confirm the transfer");
    expect(html).toContain("Confirm and send");
    expect(html).toContain("Back");
    expect(html).toContain("can&#x27;t be reversed");
  });

  it("while the wallet is signing, the button can't be pressed again", async () => {
    const html = await render(10n ** 18n, { phase: "signing" });
    expect(html).toMatch(/<button class="btn btn--primary" disabled="">Confirm in your wallet…<\/button>/);
  });

  it("the form comes first: opening Send G$ shows the form with Review, not the confirm step", async () => {
    const { modal } = await load("true");
    const html = renderToStaticMarkup(createElement(modal.default, { balance: "250", onClose: () => {} }));
    expect(html).toContain('id="send-g-to"');
    expect(html).toContain("Review");
    expect(html).not.toContain("Confirm and send");
    expect(html).not.toContain("send-g-confirm");
  });
});
