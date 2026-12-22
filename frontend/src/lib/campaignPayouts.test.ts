import { describe, expect, it } from "vitest";
import { csvLine } from "./feedbackBounty";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { campusPayoutId, CAMPUS_NOTE_MAX, KIND_LABEL, parseCampaignPayout, safeCsv, SAFE_G_TOKEN, TX_HASH_RE, type CampaignPayout, validateCampusPayout } from "./campaignPayouts";

const W1 = "0x00c8279d4b7289b386b60b516151ad54c0cb26c7";
const W2 = "0xd8bc8bd910e2d0b260e34bd9cd0870a80e53d247";
const item = (over: Partial<CampaignPayout>): CampaignPayout => ({ id: "x", kind: "feedback", payTo: W1, amountG: 100, status: "pending", createdAt: 1, ...over });

describe("safeCsv", () => {
  it("writes the Safe header and one G$ transfer per pending payout, checksummed, oldest first", () => {
    const csv = safeCsv([item({ id: "b", payTo: W2, amountG: 100, createdAt: 2 }), item({ id: "a", payTo: W1, amountG: 200, createdAt: 1 })]);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe("token_type,token_address,receiver,amount");
    expect(lines[1]).toBe(`ERC20,${SAFE_G_TOKEN},0x00C8279d4B7289b386b60B516151aD54c0cb26C7,200`);
    expect(lines[2]).toBe(`ERC20,${SAFE_G_TOKEN},0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247,100`);
  });

  it("leaves out paid payouts", () => {
    const csv = safeCsv([item({ id: "p", status: "paid", txHash: "0x" + "a".repeat(64) })]);
    expect(csv.trim()).toBe("token_type,token_address,receiver,amount");
  });

  it("the G$ token is the one the app uses", () => {
    expect(SAFE_G_TOKEN).toBe("0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A");
  });
});

describe("parsing and validation", () => {
  it("accepts a stored payout and rejects junk", () => {
    expect(parseCampaignPayout(JSON.stringify(item({})))?.payTo).toBe(W1);
    expect(parseCampaignPayout("not json")).toBeNull();
    expect(parseCampaignPayout(undefined)).toBeNull();
    expect(parseCampaignPayout(JSON.stringify({ id: 1 }))).toBeNull();
  });

  it("only a 0x + 64 hex transaction hash is accepted", () => {
    expect(TX_HASH_RE.test("0x" + "f".repeat(64))).toBe(true);
    expect(TX_HASH_RE.test("0x" + "f".repeat(40))).toBe(false);
    expect(TX_HASH_RE.test("f".repeat(64))).toBe(false);
  });
});

describe("csvLine", () => {
  it("quotes cells with commas, quotes or line breaks and doubles quotes", () => {
    expect(csvLine(["a", 1, null, "x,y", 'say "hi"', "two\nlines"])).toBe('a,1,,"x,y","say ""hi""","two\nlines"');
  });
});

describe("campus ambassador payouts", () => {
  const good = { payTo: W1, amountG: 281000, note: "Campus ambassador, Nov" };

  it("is a kind with its own label", () => {
    expect(KIND_LABEL.campus).toBe("Campus ambassador");
  });

  it("accepts a wallet, a whole G$ amount and a note; stores the wallet lowercase", () => {
    expect(validateCampusPayout(good)).toEqual({ ok: true, payTo: W1, amountG: 281000, note: "Campus ambassador, Nov" });
    const mixed = validateCampusPayout({ ...good, payTo: "0x00C8279d4B7289b386b60B516151aD54c0cb26C7" });
    expect(mixed).toMatchObject({ ok: true, payTo: W1 });
  });

  it("rejects a bad wallet, a fraction, zero, a negative, a missing note, and a long note", () => {
    expect(validateCampusPayout({ ...good, payTo: "0x1234" }).ok).toBe(false);
    expect(validateCampusPayout({ ...good, payTo: 5 }).ok).toBe(false);
    expect(validateCampusPayout({ ...good, amountG: 1.5 }).ok).toBe(false);
    expect(validateCampusPayout({ ...good, amountG: 0 }).ok).toBe(false);
    expect(validateCampusPayout({ ...good, amountG: -10 }).ok).toBe(false);
    expect(validateCampusPayout({ ...good, amountG: "100" }).ok).toBe(false);
    expect(validateCampusPayout({ ...good, note: "   " }).ok).toBe(false);
    expect(validateCampusPayout({ ...good, note: "x".repeat(CAMPUS_NOTE_MAX + 1) }).ok).toBe(false);
  });

  it("ids are prefixed campus: so they never collide with feedback or X campaign entries", () => {
    expect(campusPayoutId("abc")).toBe("campus:abc");
  });

  it("a campus payout goes into the Safe CSV like any other pending payout", () => {
    const csv = safeCsv([item({ id: "campus:1", kind: "campus", payTo: W2, amountG: 113000, note: "Bolu" })]);
    expect(csv.trim().split("\n")[1]).toBe(`ERC20,${SAFE_G_TOKEN},0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247,113000`);
  });

  it("the route accepts create and checks the payout before storing it", () => {
    const route = readFileSync(join(__dirname, "../../app/api/admin/campaign-payouts/route.ts"), "utf8");
    expect(route).toContain('if (body.action === "create") {');
    expect(route).toContain("validateCampusPayout({ payTo: body.payTo, amountG: body.amountG, note: body.note })");
    expect(route).toContain("await addCampaignPayout(client, item);");
  });
});
