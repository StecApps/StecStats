import { describe, it, expect } from 'vitest';
import { FREE_FEATURES, PRO_FEATURES, PREMIUM_FEATURES, getPaywallCopy } from './index.js';

describe('parent paywall context', () => {
  it.each([
    ['highlight', 'Share highlight reels with family and coaches'],
    ['profile', "Share your player's progress with family and coaches"],
    ['career', 'Keep every season in one career record'],
  ])('uses the %s headline and first benefit', (context, headline) => {
    expect(getPaywallCopy(context).headline).toBe(headline);
    expect(getPaywallCopy(context).firstFeature).not.toBe(PRO_FEATURES[0]);
    expect(getPaywallCopy([context]).headline).toBe(headline);
  });
  it('preserves Free and safely defaults unknown contexts', () => {
    expect(FREE_FEATURES).toEqual(['1 player', 'Current season stats', 'Basic box scores']);
    expect(getPaywallCopy('unknown')).toEqual(getPaywallCopy());
  });
});

describe('@workspace/plan-copy feature arrays', () => {
  it('FREE_FEATURES is a non-empty array of strings', () => {
    expect(Array.isArray(FREE_FEATURES)).toBe(true);
    expect(FREE_FEATURES.length).toBeGreaterThan(0);
    FREE_FEATURES.forEach((f) => {
      expect(typeof f).toBe('string');
      expect(f.trim().length).toBeGreaterThan(0);
    });
  });

  it('PRO_FEATURES is a non-empty array of strings', () => {
    expect(Array.isArray(PRO_FEATURES)).toBe(true);
    expect(PRO_FEATURES.length).toBeGreaterThan(0);
    PRO_FEATURES.forEach((f) => {
      expect(typeof f).toBe('string');
      expect(f.trim().length).toBeGreaterThan(0);
    });
  });

  it('PREMIUM_FEATURES is a non-empty array of strings', () => {
    expect(Array.isArray(PREMIUM_FEATURES)).toBe(true);
    expect(PREMIUM_FEATURES.length).toBeGreaterThan(0);
    PREMIUM_FEATURES.forEach((f) => {
      expect(typeof f).toBe('string');
      expect(f.trim().length).toBeGreaterThan(0);
    });
  });
});
