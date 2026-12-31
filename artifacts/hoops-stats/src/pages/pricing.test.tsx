import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { beforeEach, describe, expect, it, vi } from "vitest";

const plan = (amount: number) => ({ available: true, amount, currency: "usd", priceId: "p" });
const prices = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@clerk/react", () => ({ useUser: () => ({ isSignedIn: false, isLoaded: true }) }));
vi.mock("@workspace/api-client-react", () => ({
  useCreateCheckoutSession: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useGetBillingPrices: () => ({ data: prices.current, isLoading: false }),
}));
vi.mock("@/components/marketing-header", () => ({ default: () => null }));
import Pricing from "./pricing";

const page = (search = "") => renderToStaticMarkup(<Router ssrPath="/pricing" ssrSearch={search}><Pricing /></Router>);

describe("pricing page without the Season Pass", () => {
  beforeEach(() => { prices.current = { monthly: plan(999), annual: plan(2999), seasonPass: { available: false, amount: null, currency: null, priceId: null } }; });

  it("opens on Monthly with the trial, even from an old Season Pass link", () => {
    for (const html of [page(), page("plan=season_pass")]) {
      expect(html).toContain("Try Pro Free for 14 Days");
      expect(html).not.toContain("Season Pass");
      expect(html).not.toContain("Get 6 months of Pro");
    }
  });

  it("shows the Annual savings against Monthly", () => {
    expect(page()).toContain("save 75%");
  });
});
