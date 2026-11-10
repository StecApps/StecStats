import { describe, expect, it } from "vitest";
import { activeSeasonPass, addSeasonPassTerm, seasonPassEnd } from "../seasonPassPolicy";

const receipt = (id: string, date: string, revoked = false) => ({
  receiptId: id, purchasedAt: new Date(date), revoked,
});

describe("six-month Season Pass policy", () => {
  it("grants exactly six calendar months from purchase", () => {
    expect(seasonPassEnd([receipt("one", "2026-01-15T18:20:00Z")])?.toISOString()).toBe("2026-07-15T18:20:00.000Z");
  });
  it.each([
    ["2026-08-31T10:00:00Z", "2027-02-28T10:00:00.000Z"],
    ["2027-08-31T10:00:00Z", "2028-02-29T10:00:00.000Z"],
  ])("clamps month-end dates %s", (purchase, end) => {
    expect(addSeasonPassTerm(new Date(purchase)).toISOString()).toBe(end);
  });
  it("extends an active pass by six months, not six months from delivery", () => {
    expect(seasonPassEnd([
      receipt("one", "2026-01-15T18:20:00Z"),
      receipt("two", "2026-02-01T12:00:00Z"),
    ])?.toISOString()).toBe("2027-01-15T18:20:00.000Z");
  });
  it("starts a new term at purchase after expiration", () => {
    expect(seasonPassEnd([
      receipt("one", "2026-01-01T00:00:00Z"),
      receipt("two", "2026-10-01T00:00:00Z"),
    ])?.toISOString()).toBe("2027-04-01T00:00:00.000Z");
  });
  it("does not add time for replay/restore or out-of-order delivery", () => {
    const one = receipt("one", "2026-01-01T00:00:00Z");
    const two = receipt("two", "2026-03-01T00:00:00Z");
    expect(seasonPassEnd([two, one, one, two])?.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
  it("revokes a refunded purchase without removing another paid receipt", () => {
    expect(seasonPassEnd([
      receipt("one", "2026-01-01T00:00:00Z"),
      receipt("two", "2026-03-01T00:00:00Z", true),
    ])?.toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });
  it("has no access after the only purchase is refunded", () => {
    expect(seasonPassEnd([receipt("one", "2026-01-01T00:00:00Z", true)])).toBeNull();
  });
  it("expires at the exact end without requiring an expiration webhook", () => {
    const end = new Date("2026-07-01T00:00:00Z");
    expect(activeSeasonPass(end, new Date(end.getTime() - 1))).toBe(true);
    expect(activeSeasonPass(end, end)).toBe(false);
    expect(activeSeasonPass(end, new Date("2026-07-02"))).toBe(false);
  });
});
