import { findRevenueCatPackages, selectRevenueCatPackage, getPurchaseDisclosure } from '@/lib/revenuecatConfig';
import { getPaywallCopy, FREE_FEATURES, PRO_FEATURES } from '@workspace/plan-copy';

const monthly = { identifier: '$rc_monthly', product: { priceString: '€8,99' } };
const annual = { identifier: '$rc_annual', product: { priceString: '€59,99' } };
const season = { identifier: 'season_pass', product: { priceString: '€28,49' } };

describe('optional Season Pass selection', () => {
  test('preserves subscriptions without a Season Pass', () => {
    expect(findRevenueCatPackages([monthly, annual]).seasonPass).toBeNull();
    expect(selectRevenueCatPackage([monthly, annual], 'annual')).toBe(annual);
    expect(selectRevenueCatPackage([monthly, annual], 'monthly')).toBe(monthly);
  });
  test('selects the exact offered package without replacing subscriptions', () => {
    expect(selectRevenueCatPackage([monthly, season, annual], 'seasonPass')).toBe(season);
    expect(selectRevenueCatPackage([monthly, season, annual], 'annual')).toBe(annual);
    expect(selectRevenueCatPackage([monthly, season, annual], 'monthly')).toBe(monthly);
  });
  test('falls back safely if the pass disappears', () => {
    expect(selectRevenueCatPackage([monthly, annual], 'seasonPass')).toBe(annual);
    expect(selectRevenueCatPackage([monthly], 'annual')).toBe(monthly);
    expect(selectRevenueCatPackage([], 'seasonPass')).toBeNull();
  });
  test('never mistakes lifetime access for a season', () => {
    expect(findRevenueCatPackages([{ identifier: '$rc_lifetime' }]).seasonPass).toBeNull();
  });
  test('discloses store price, no renewal, and no subscription trial for the pass', () => {
    const copy = getPurchaseDisclosure('seasonPass', season.product.priceString);
    expect(copy).toContain('€28,49');
    expect(copy).toContain('no renewal');
    expect(copy).toContain('no free trial');
    expect(copy).not.toMatch(/Automatically renews|14-day free trial/i);
    expect(getPurchaseDisclosure('annual', annual.product.priceString)).toContain('14-day free trial');
    expect(getPurchaseDisclosure('monthly', monthly.product.priceString)).toContain('Automatically renews');
  });
});

describe('parent paywall context', () => {
  test.each([
    ['highlight', 'Share highlight reels with family and coaches'],
    ['profile', "Share your player's progress with family and coaches"],
    ['career', 'Keep every season in one career record'],
  ])('%s has a contextual headline and first benefit', (context, headline) => {
    expect(getPaywallCopy(context).headline).toBe(headline);
    expect(getPaywallCopy(context).firstFeature).not.toBe(PRO_FEATURES[0]);
  });
  test('keeps Free unchanged and unknown contexts safe', () => {
    expect(FREE_FEATURES).toEqual(['1 player', 'Current season stats', 'Basic box scores']);
    expect(getPaywallCopy('unknown')).toEqual(getPaywallCopy());
  });
});
