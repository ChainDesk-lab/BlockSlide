import { afterEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import TestRenderer, { act, type ReactTestRenderer, type ReactTestInstance } from "react-test-renderer";
import { FeedbackCardView } from "./FeedbackCard";
import type { FeedbackStatus, SubmitState } from "../hooks/useFeedback";
import { FEEDBACK_CAMPAIGN } from "../config/campaigns";
import { draftKey, previewDraftKey, DRAFT_PREFIX, type DraftStore } from "../lib/feedbackStepper";

const KEY = draftKey("0x00000000000000000000000000000000000000aa", FEEDBACK_CAMPAIGN.id);
const PREVIEW_KEY = previewDraftKey(FEEDBACK_CAMPAIGN.id);
const status: FeedbackStatus = {
  open: true, startsAt: FEEDBACK_CAMPAIGN.startsAt, endsAt: FEEDBACK_CAMPAIGN.endsAt, poolG: 5000,
  questions: FEEDBACK_CAMPAIGN.questions, count: 3, rewardsLeft: 37, nextRewardG: 200, submitted: false, mine: null,
};
const idle: SubmitState = { status: "idle" };

function memoryStore(): DraftStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const mounted: ReactTestRenderer[] = [];
interface MountOpts { preview?: boolean; key?: string | null; store?: DraftStore | null; submit?: SubmitState; initialStep?: number; initialAnswers?: Record<string, unknown> }
/** Mounts the card like a page load. Calling it again after unmount is a refresh or a return to the page. */
function mount(o: MountOpts = {}): ReactTestRenderer {
  let r!: ReactTestRenderer;
  act(() => {
    r = TestRenderer.create(createElement(FeedbackCardView, {
      status: o.preview ? null : status,
      submit: o.submit ?? idle,
      isOwn: true, verified: true, onSubmit: () => {},
      preview: o.preview ?? false,
      draftKey: o.key === undefined ? KEY : o.key,
      store: o.store,
      initialStep: o.initialStep,
      initialAnswers: o.initialAnswers,
    }));
  });
  mounted.push(r);
  return r;
}
afterEach(() => {
  while (mounted.length) act(() => mounted.pop()!.unmount());
});

const text = (n: ReactTestInstance): string =>
  n.children.map((c) => (typeof c === "string" ? c : text(c as ReactTestInstance))).join("");
const hasText = (r: ReactTestRenderer, s: string): boolean =>
  r.root.findAll((n) => typeof n.type === "string" && text(n).includes(s)).length > 0;
const button = (r: ReactTestRenderer, label: string): ReactTestInstance | undefined =>
  r.root.findAll((n) => n.type === "button" && text(n).includes(label))[0];
const press = (r: ReactTestRenderer, label: string) => {
  const b = button(r, label);
  if (!b) throw new Error(`no button "${label}"`);
  act(() => b.props.onClick());
};
const input = (r: ReactTestRenderer, value: string): ReactTestInstance =>
  r.root.findAll((n) => n.type === "input" && n.props.value === value)[0];
const pick = (r: ReactTestRenderer, value: string) => act(() => input(r, value).props.onChange());
const checked = (r: ReactTestRenderer, value: string) => input(r, value).props.checked === true;
const stepIs = (r: ReactTestRenderer, n: number) => hasText(r, `Question ${n} of 9`);

describe("bug 1: a refresh restarts the form (preview)", () => {
  it("keeps the step and the answers after a refresh", () => {
    const store = memoryStore();
    const a = mount({ preview: true, key: PREVIEW_KEY, store });
    pick(a, "MiniPay");
    press(a, "Next");
    expect(stepIs(a, 2)).toBe(true);
    act(() => a.unmount());
    const b = mount({ preview: true, key: PREVIEW_KEY, store });
    expect(stepIs(b, 2)).toBe(true);
    press(b, "Back");
    expect(checked(b, "MiniPay")).toBe(true);
  });
});

describe("bug 1 and 3: a refresh or leaving and coming back restarts the form (live)", () => {
  it("keeps the step and the answers after a refresh or a return to the page", () => {
    const store = memoryStore();
    const a = mount({ store });
    pick(a, "MiniPay");
    press(a, "Next");
    act(() => a.unmount());
    const b = mount({ store });
    expect(stepIs(b, 2)).toBe(true);
    press(b, "Back");
    expect(checked(b, "MiniPay")).toBe(true);
  });
});

describe("bug 2: moving between questions clears answers", () => {
  it("an answer is still there after Next, Back and Next", () => {
    const a = mount({ store: memoryStore() });
    pick(a, "MiniPay");
    press(a, "Next");
    pick(a, "Every day");
    press(a, "Back");
    expect(checked(a, "MiniPay")).toBe(true);
    press(a, "Next");
    expect(checked(a, "Every day")).toBe(true);
  });
});

describe("bug 4: Back and Next on every step", () => {
  it("Back is hidden only on step 1; Next waits for a valid answer", () => {
    const a = mount({ store: memoryStore() });
    expect(button(a, "Back")).toBeUndefined();
    expect(button(a, "Next")?.props.disabled).toBe(true);
    pick(a, "MiniPay");
    press(a, "Next");
    expect(button(a, "Back")).toBeDefined();
    expect(button(a, "Next")).toBeDefined();
  });

  it("the footer is there on every question and on the review", () => {
    const a = mount({ store: memoryStore(), initialStep: 9, initialAnswers: complete() });
    expect(a.root.findAll((n) => typeof n.props.className === "string" && n.props.className.includes("fb-foot")).length).toBe(1);
    expect(button(a, "Back")).toBeDefined();
    expect(button(a, "Next")).toBeUndefined();
  });

  it("Review replaces Next on the last question", () => {
    const a = mount({ store: memoryStore(), initialStep: 8, initialAnswers: complete() });
    expect(button(a, "Review")).toBeDefined();
  });
});

describe("Edit from the review", () => {
  it("jumps to the answer with it filled in, and Next returns to the review", () => {
    const a = mount({ store: memoryStore(), initialStep: 9, initialAnswers: complete() });
    const edit = a.root.findAll((n) => n.type === "button" && n.props["aria-label"] === "Edit: How often do you play?")[0];
    act(() => edit.props.onClick());
    expect(stepIs(a, 2)).toBe(true);
    expect(checked(a, "Every day")).toBe(true);
    press(a, "Next");
    expect(hasText(a, "Check your answers")).toBe(true);
  });
});

describe("saving and clearing", () => {
  it("shows Progress saved after an answer", () => {
    const a = mount({ store: memoryStore() });
    pick(a, "MiniPay");
    expect(hasText(a, "Progress saved")).toBe(true);
  });

  it("a successful send clears the saved progress", () => {
    const store = memoryStore();
    const a = mount({ store });
    pick(a, "MiniPay");
    expect(store.data.has(KEY)).toBe(true);
    act(() => a.unmount());
    mount({ store, submit: { status: "sent", rewardG: 200, poolFinished: false } });
    expect([...store.data.keys()].filter((k) => k.startsWith(DRAFT_PREFIX))).toEqual([]);
  });

  it("the preview saves under its own key and never clears a real player's key", () => {
    const store = memoryStore();
    store.setItem(KEY, JSON.stringify({ index: 4, answers: { q1: "MiniPay" } }));
    const a = mount({ preview: true, key: PREVIEW_KEY, store });
    pick(a, "X (Twitter)");
    expect(store.data.has(PREVIEW_KEY)).toBe(true);
    expect(store.data.has(KEY)).toBe(true);
  });

  it("the preview still cannot send", () => {
    const a = mount({ preview: true, key: PREVIEW_KEY, store: memoryStore(), initialStep: 9, initialAnswers: complete() });
    const send = button(a, "Send feedback");
    expect(send?.props.disabled).toBe(true);
  });
});

/** Answers that pass every question. */
function complete(): Record<string, unknown> {
  return {
    q1: "MiniPay", q2: "Every day", q3: ["The leaderboard"], q4: ["Gas or wallet problems"], q5: 4,
    q6: "Daily rewards", q7: "More daily challenges and cheaper boosts, please.", q8: 9,
  };
}
