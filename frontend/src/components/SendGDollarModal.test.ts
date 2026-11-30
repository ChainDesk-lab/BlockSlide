/**
 * The Send G$ window: what the review shows, the done message, the keyboard, and the wallet menu's
 * Send G$ button in dark mode. The tests run in node without a DOM, so the window is rendered to
 * static markup: its views are rendered directly, and the whole window with the send hook's state
 * supplied (the hook's real transfer produces that state).
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatUnits } from "viem";

const ME = "0x00000000000000000000000000000000000000aa";
const FRIEND = "0x1111111111111111111111111111111111111111";
const VALID = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";

let hookStatus: SendStatus = { phase: "idle" };
const send = vi.fn(async () => true);
const reset = vi.fn();

vi.mock("wagmi", () => ({ useWriteContract: () => ({ writeContractAsync: vi.fn() }) }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ authType: "magic", address: ME }) }));
vi.mock("../hooks/useSigner", () => ({ useSigner: () => ({ signer: null, isReady: true, error: null }) }));
vi.mock("../contexts/NoGasContext", () => ({ useNoGas: () => ({ triggerNoGas: vi.fn() }) }));
vi.mock("../hooks/useContractData", () => ({
  useContractAddress: () => ME,
  useContractPublicClient: () => ({ getCode: async () => undefined }),
}));
// The window gets the state supplied here; the real transfer (transferG) is kept.
vi.mock("../hooks/useSendGDollar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/useSendGDollar")>()),
  useSendGDollar: () => ({ send, status: hookStatus, reset }),
}));

import SendGDollarModal, { SendReview, handleDialogKey, tabTarget, type SendReviewData } from "./SendGDollarModal";
import { transferG, type SendDeps, type SendStatus } from "../hooks/useSendGDollar";
import { checkSend } from "../lib/sendGDollar";

/** The visible text: tags dropped, React's escapes undone. */
const text = (html: string) =>
  html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

beforeEach(() => {
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  hookStatus = { phase: "idle" };
});

describe("the window", () => {
  it("opens on the form: a dialog named by its title, the address field, and nothing to review yet", () => {
    const html = renderToStaticMarkup(createElement(SendGDollarModal, { balance: "100", onClose: () => {} }));
    const dialog = /<div class="htp-modal send-g"[^>]*>/.exec(html)?.[0] ?? "";
    for (const attr of ['role="dialog"', 'aria-modal="true"', 'aria-labelledby="send-g-title"', 'tabindex="-1"']) {
      expect(dialog).toContain(attr);
    }
    expect(html).toContain('id="send-g-title"');
    expect(html).toContain('id="send-g-to"');
    expect(html).not.toContain("send-g__parsed"); // no amount typed, so no "= … G$" line
    expect(html).toMatch(/<button class="btn btn--primary" disabled="">Review<\/button>/);
  });
});

describe("the review", () => {
  const review = (over: Partial<SendReviewData> = {}): SendReviewData =>
    ({ to: VALID, amountWei: 12_500_000_000_000_000_000n, contract: false, firstSend: false, ...over });
  const show = (over: Partial<SendReviewData> = {}, status: SendStatus = { phase: "idle" }, overBalance = false) =>
    renderToStaticMarkup(createElement(SendReview, { review: review(over), status, overBalance, onSend: () => {}, onBack: () => {} }));

  it("shows the full checksummed address in monospace, its first and last 6 characters emphasised", () => {
    const html = show();
    expect(html).toContain('<code class="send-g__address">0x<strong>5aAeb6</strong>053F3E94C9b9A09f33669435E7Ef<strong>1BeAed</strong></code>');
    expect(text(html)).toContain(VALID);
    expect(html).toContain("<strong>12.5 G$</strong>");
    expect(text(html)).toContain("Paste addresses, don't type them.");
  });

  it("warns when the address is a contract, without blocking the send", () => {
    const html = show({ contract: true });
    expect(text(html)).toContain("This is a contract address. Make sure it can receive G$ on Celo.");
    expect(html).toContain('<button class="btn btn--primary">Send G$</button>');
    expect(text(show({ contract: false }))).not.toContain("contract address");
  });

  it("suggests a small amount first when it's the first send to that address this session", () => {
    expect(text(show({ firstSend: true }))).toContain("Send a small amount first");
    expect(text(show({ firstSend: false }))).not.toContain("small amount");
  });

  it("stops the send if the balance has dropped below the amount since Review", () => {
    const html = show({}, { phase: "idle" }, true);
    expect(text(html)).toContain("That's more G$ than you have now.");
    expect(html).toContain('<button class="btn btn--primary" disabled="">Send G$</button>');
  });
});

describe("the done message", () => {
  it("after a Max send: the whole balance, to the address paid, taken from the transfer itself", async () => {
    const balanceWei = 1234567890123456789012n;
    const balance = formatUnits(balanceWei, 18); // the wallet menu's balance; Max types exactly this
    const check = checkSend({ to: FRIEND, amount: balance, from: ME, balanceWei });
    if (!check.ok) throw new Error(check.message);

    const steps: SendStatus[] = [];
    const deps: SendDeps = {
      address: ME,
      publicClient: {
        estimateGas: async () => 60_000n,
        getGasPrice: async () => 25_000_000_000n,
        waitForTransactionReceipt: async () => ({ status: "success" }),
      } as unknown as SendDeps["publicClient"],
      authType: "magic",
      signer: { request: async () => "0xfeed" },
      writeContractAsync: vi.fn() as unknown as SendDeps["writeContractAsync"],
      triggerNoGas: () => {},
    };
    expect(await transferG(deps, check.to, check.amountWei, (s) => steps.push(s))).toBe(true);
    hookStatus = steps[steps.length - 1];

    // The form itself is empty here, so the message can only come from the done state.
    const html = renderToStaticMarkup(createElement(SendGDollarModal, { balance, onClose: () => {} }));
    expect(text(html)).toContain("Sent 1234.567890123456789012 G$ to 0x1111…1111");
    expect(html).toContain('href="https://celoscan.io/tx/0xfeed"');
    expect(html).not.toContain('id="send-g-to"');
  });
});

describe("the keyboard", () => {
  const el = (name: string) => ({ name, focus: vi.fn() });
  type El = ReturnType<typeof el>;
  type Ctx = { sending: boolean; close: ReturnType<typeof vi.fn>; dialog: El; focusables: () => El[]; active: unknown };
  const key = (k: string, shiftKey = false) => ({ key: k, shiftKey, preventDefault: vi.fn() });
  const [address, amount, review] = [el("address"), el("amount"), el("review")];
  const ctx = (over: Partial<Ctx> = {}): Ctx =>
    ({ sending: false, close: vi.fn(), dialog: el("window"), focusables: () => [address, amount, review], active: null, ...over });

  beforeEach(() => { for (const e of [address, amount, review]) e.focus.mockClear(); });

  it("Escape closes the window", () => {
    const c = ctx();
    handleDialogKey(key("Escape"), c);
    expect(c.close).toHaveBeenCalledTimes(1);
  });

  it("Escape does nothing while a transfer is being sent", () => {
    const c = ctx({ sending: true });
    handleDialogKey(key("Escape"), c);
    expect(c.close).not.toHaveBeenCalled();
  });

  it("Tab from the last control goes to the first, and Shift+Tab from the first to the last", () => {
    const tab = key("Tab");
    handleDialogKey(tab, ctx({ active: review }));
    expect(address.focus).toHaveBeenCalled();
    expect(tab.preventDefault).toHaveBeenCalled();
    handleDialogKey(key("Tab", true), ctx({ active: address }));
    expect(review.focus).toHaveBeenCalled();
  });

  it("Tab between controls inside the window is left to the browser", () => {
    const tab = key("Tab");
    handleDialogKey(tab, ctx({ active: amount }));
    expect(tab.preventDefault).not.toHaveBeenCalled();
  });

  it("focus that has left the window comes back in", () => {
    handleDialogKey(key("Tab"), ctx({ active: el("a link on the page") }));
    expect(address.focus).toHaveBeenCalled();
    handleDialogKey(key("Tab", true), ctx({ active: null }));
    expect(review.focus).toHaveBeenCalled();
  });

  it("with every control disabled while sending, focus stays on the window", () => {
    const c = ctx({ sending: true, focusables: () => [] });
    handleDialogKey(key("Tab"), c);
    expect(c.dialog.focus).toHaveBeenCalled();
  });

  it("other keys are left alone", () => {
    const c = ctx();
    const enter = key("Enter");
    handleDialogKey(enter, c);
    expect(enter.preventDefault).not.toHaveBeenCalled();
    expect(c.close).not.toHaveBeenCalled();
  });

  it("tabTarget wraps only at the ends", () => {
    expect(tabTarget(["a", "b", "c"], "b", false)).toBeNull();
    expect(tabTarget(["a", "b", "c"], "c", false)).toBe("a");
    expect(tabTarget(["a", "b", "c"], "a", true)).toBe("c");
    expect(tabTarget([], "a", false)).toBeNull();
  });
});

describe("the wallet menu's Send G$ button", () => {
  const css = readFileSync(join(__dirname, "../index.css"), "utf8");
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  it("has the brand fill in dark mode, set by the theme class and by the system setting", () => {
    expect(css).toContain("html.dark-mode .wallet-dropdown__send:not(:disabled) { background: var(--brand-500); color: #fff; }");
    expect(css).toMatch(/@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\.light-mode\) \.wallet-dropdown__send:not\(:disabled\) \{ background: var\(--brand-500\); color: #fff; \}/);
  });

  it("white on the brand fill passes 4.5:1", () => {
    const brand = /--brand-500:\s*(#[0-9A-Fa-f]{6})/.exec(css)?.[1] ?? "";
    expect(contrast("#FFFFFF", brand)).toBeGreaterThanOrEqual(4.5);
  });

  it("looks disabled only when it is", () => {
    expect(css).toContain(".wallet-dropdown__send:disabled { opacity: 0.45; cursor: not-allowed; }");
  });
});
