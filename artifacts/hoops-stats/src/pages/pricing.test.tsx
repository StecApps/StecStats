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

describe("pricing page Season Pass", () => {
  beforeEach(() => { prices.current = { monthly: plan(999), annual: plan(5999), seasonPass: plan(2999) }; });

  it("opens on the Season Pass from the home page link", () => {
    const html = page("plan=season_pass");
    expect(html).toContain("Get 6 months of Pro");
    expect(html).toContain("One payment of $29.99");
    expect(html).not.toContain("Try Pro Free for 14 Days");
  });

  it("opens on Monthly otherwise and points to the Season Pass", () => {
    const html = page();
    expect(html).toContain("Try Pro Free for 14 Days");
    expect(html).toContain("Get 6 months of Pro for $29.99");
  });

  it("does not point to the Season Pass when it is not on sale", () => {
    prices.current = { monthly: plan(999), annual: plan(5999), seasonPass: { available: false, amount: null, currency: null, priceId: null } };
    expect(page()).not.toContain("Rather not subscribe?");
  });
});
