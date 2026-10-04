import { describe, expect, it } from "vitest";
import { parseApprovedFilmReplacement } from "../approvedFilmReplacementPlan";

const plan = {
  gameId: 7, ownerId: 3, durationMs: 100_000,
  expectedObjectPath: "/objects/uploads/3/old",
  replacementObjectPath: "/objects/uploads/3/new",
};
describe("operator-approved film replacement scope", () => {
  it("accepts an exact, owner-scoped replacement", () => {
    expect(parseApprovedFilmReplacement(JSON.stringify(plan))).toEqual(plan);
  });
  it("rejects another owner's film, paths outside storage, and a no-op", () => {
    for (const replacementObjectPath of [
      "/objects/uploads/4/new", "/public/new", plan.expectedObjectPath,
      "/objects/uploads/3/../4/new", "/objects/uploads/3/new?override=1",
    ]) {
      expect(() => parseApprovedFilmReplacement(JSON.stringify({ ...plan, replacementObjectPath }))).toThrow();
    }
  });
  it("rejects invalid IDs, durations and unrecognized fields", () => {
    for (const change of [{ gameId: 0 }, { ownerId: -1 }, { durationMs: 0 }, { durationMs: 1.5 }, { extra: true }]) {
      expect(() => parseApprovedFilmReplacement(JSON.stringify({ ...plan, ...change }))).toThrow();
    }
  });
});