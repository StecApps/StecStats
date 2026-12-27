/**
 * Canonical feature-list copy for Free / Pro / Premium plan tiers.
 *
 * This is the single source of truth consumed by:
 *   - artifacts/hoops-stats/src/pages/pricing.tsx
 *   - artifacts/hoops-stats/src/pages/billing.tsx
 *   - artifacts/hoops-mobile/app/paywall.tsx
 *
 * Edit copy HERE only — never in the consumer files.
 */

export const FREE_FEATURES: string[] = [
  '1 player',
  'Current season stats',
  'Basic box scores',
];

export const PRO_FEATURES: string[] = [
  "Follow your players across unlimited seasons",
  "Keep your player's stats in one career dashboard",
  'Understand progress with shooting gauges & advanced stats',
  "Live streams for relatives who can't make the game",
  'Save game video & share highlight reels with family',
  'Upload highlights to YouTube with a game box score',
  "Share your player's profile with family and coaches",
];

/** The one-time 6-month plan. The server only sells it at this price (seasonPassPolicy.ts). */
export const SEASON_PASS = { price: '$29.99', perMonth: '$5', months: 6 };

export type PaywallContext = 'highlight' | 'profile' | 'career';

export function getPaywallCopy(context?: string | string[] | null) {
  const value = Array.isArray(context) ? context[0] : context;
  switch (value) {
    case 'highlight':
      return { headline: 'Share highlight reels with family and coaches', firstFeature: 'Save and share the plays you want to remember' };
    case 'profile':
      return { headline: "Share your player's progress with family and coaches", firstFeature: "Give family and coaches one link to your player's stats" };
    case 'career':
      return { headline: 'Keep every season in one career record', firstFeature: "Follow your player's progress across teams and seasons" };
    default:
      return { headline: "Follow your player's basketball journey", firstFeature: PRO_FEATURES[0] };
  }
}

export const PREMIUM_FEATURES: string[] = [
  'Everything in Pro',
  'Auto-Follow camera during recording',
  'Player tracking photos',
  'More features coming',
];
