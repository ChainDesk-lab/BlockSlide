import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Non-decision notices (Telegram invite, feature notices, Flowstate vote) go through the toast queue.
// Only decision modals (verify, gas, rewind) stay modal.
const app = readFileSync(resolve(__dirname, "../App.tsx"), "utf8");

describe("notifications move to the toast queue", () => {
  it("Telegram invite is a toast with join and not-this-week actions", () => {
    expect(app).toContain('if (prompt !== "telegram" || !address) return;');
    expect(app).toContain('{ label: "Join Telegram", onClick:');
    expect(app).toContain('{ label: "Not this week", onClick: () => dismissTelegramForWeek(address) }');
  });

  it("the Telegram pop-up modal is no longer rendered", () => {
    expect(app).not.toContain("<TelegramPromptModal");
    expect(app).not.toContain("TelegramPromptModal");
  });

  it("feature notices become toasts once each, then are dismissed", () => {
    expect(app).toContain("const shownNotifRef = useRef<Set<string>>(new Set());");
    expect(app).toContain("if (shownNotifRef.current.has(n.id)) continue;");
    expect(app).toContain("showToast(toast.message, toast.type, undefined, toast.actions);");
    expect(app).toContain("dismissNotification(n.id);");
  });

  it("the feature notice modal renderer is gone", () => {
    expect(app).not.toContain("FeatureNotificationRenderer");
    expect(app).not.toContain("FeatureNotification from");
  });

  it("Undo and cosmetics open the Shop by router push, not a hash change", () => {
    expect(app).toContain('router.push("/?tab=shop")');
    expect(app).not.toContain('window.location.hash = "#shop"');
  });

  it("verify and gas prompts remain modal", () => {
    expect(app).toContain("VerifyPromptModal");
  });
});
