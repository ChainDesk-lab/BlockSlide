/**
 * The activity API is never served from a cache: every request is computed, and the response says no-store.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const compute = vi.fn();
vi.mock("./bountyCategoriesServer", () => ({ computeCategories: (...a: unknown[]) => compute(...a) }));
const { GET } = await import("../../app/api/bounties/activity/route");

const req = (id = "bounty-5") => new NextRequest(`http://localhost/api/bounties/activity?id=${id}`);
const categories = (shoppers: number) => ({ id: "bounty-5", status: "live", today: 1, dayStarts: [], scan: { complete: true }, shoppers: { players: [{ id: "0xa", purchases: shoppers }] } });

describe("GET /api/bounties/activity", () => {
  beforeEach(() => compute.mockReset());

  it("computes on every request (no in-process copy) and says no-store, so a stale count is never served", async () => {
    compute.mockResolvedValueOnce({ categories: categories(3) }).mockResolvedValueOnce({ categories: categories(12) });
    const first = await GET(req());
    expect(await first.json()).toMatchObject({ shoppers: { players: [{ purchases: 3 }] } });
    const second = await GET(req());
    expect(await second.json()).toMatchObject({ shoppers: { players: [{ purchases: 12 }] } });
    expect(compute).toHaveBeenCalledTimes(2);
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    expect(second.headers.get("Cache-Control")).toBe("no-store");
    expect(first.headers.get("s-maxage")).toBeNull();
  });

  it("returns 503 (no-store) when the scan can't be read, never a partial result", async () => {
    compute.mockRejectedValueOnce(new Error("saved scan unreadable"));
    const res = await GET(req());
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("404 (no-store) for an unknown bounty", async () => {
    compute.mockResolvedValueOnce(null);
    const res = await GET(req("nope"));
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});
