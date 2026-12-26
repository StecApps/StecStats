import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { describe, expect, it, vi } from "vitest";

const players = vi.hoisted(() => ({ query: {} as Record<string, unknown> }));
vi.mock("@workspace/api-client-react", () => ({ useListPlayers: () => players.query, useCreateCheckoutSession: () => ({}) }));
vi.mock("@clerk/react", () => ({ useUser: () => ({}) }));
vi.mock("@/components/layout", () => ({ default: () => null }));
const { OnboardingGate } = await import("./signed-in-app");

const render = (query: Record<string, unknown>) => {
  players.query = { isLoading: false, isError: false, isFetching: false, refetch: vi.fn(), ...query };
  return renderToStaticMarkup(<Router ssrPath="/dashboard"><OnboardingGate><p>My season</p></OnboardingGate></Router>);
};

describe("OnboardingGate", () => {
  it("offers Try again when the players request fails, not the new-parent setup", () => {
    const html = render({ data: undefined, isError: true });
    expect(html).toContain("Your games didn&#x27;t load");
    expect(html).toContain("Try again");
    expect(html).not.toContain("My season");
  });

  it("keeps showing saved players when a refresh fails", () => {
    expect(render({ data: [{ id: 1 }], isError: true })).toContain("My season");
  });

  it("sends a new account with no players to setup", () => {
    expect(render({ data: [] })).not.toContain("My season");
  });
});
