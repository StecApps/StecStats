/**
 * Render smoke-test for the paywall screen.
 *
 * Asserts that Free and Pro feature strings from @workspace/plan-copy appear
 * in the rendered component tree, while unavailable Premium messaging stays
 * hidden from customers.
 */

// ── Mocks (hoisted before imports) ───────────────────────────────────────────

jest.mock('expo-router', () => ({
  useRouter: jest.fn(() => ({ back: jest.fn() })),
  useLocalSearchParams: jest.fn(() => ({})),
}));

jest.mock('expo-web-browser', () => ({
  openBrowserAsync: jest.fn(),
}));

jest.mock('@/hooks/useColors', () => ({
  useColors: jest.fn(() => ({
    background: '#000',
    foreground: '#fff',
    primary: '#f97316',
    card: '#111',
    border: '#333',
    muted: '#222',
    mutedForeground: '#888',
    destructive: '#ef4444',
    input: '#111',
  })),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: jest.fn(() => ({ top: 0, bottom: 0, left: 0, right: 0 })),
}));

jest.mock('@/lib/revenuecat', () => ({
  useSubscription: jest.fn(() => ({
    offerings: null,
    offeringsRefetch: jest.fn(),
    offeringsIssue: {
      title: 'Plans unavailable',
      message: "Plans aren't available right now. Please try again later.",
    },
    isOfferingsRefetching: false,
    purchase: jest.fn(),
    restore: jest.fn(),
    isPurchasing: false,
    isRestoring: false,
    isPro: false,
    isPremium: false,
    configured: false,
    isLoading: false,
  })),
}));

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(),
  notificationAsync: jest.fn(),
  ImpactFeedbackStyle: { Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success' },
}));

jest.mock('@expo/vector-icons', () => ({
  Ionicons: () => null,
}));

jest.mock('expo-image', () => ({
  Image: () => null,
}));

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: jest.fn(() => ({ invalidateQueries: jest.fn() })),
}));

jest.mock('@workspace/api-client-react', () => ({
  getGetBillingStatusQueryKey: jest.fn(() => ['billing-status']),
}));

jest.mock('react-native', () => {
  const React = require('react');

  const hostEl = (name: string) =>
    function MockRNComponent({ children, ...rest }: any) {
      return React.createElement(name, rest, children);
    };

  return {
    View: hostEl('View'),
    Text: hostEl('Text'),
    ScrollView: hostEl('ScrollView'),
    TouchableOpacity: hostEl('TouchableOpacity'),
    ActivityIndicator: hostEl('ActivityIndicator'),
    StyleSheet: {
      create: (s: any) => s,
      flatten: (s: any) => s,
      absoluteFill: {},
      absoluteFillObject: {},
    },
    Alert: { alert: jest.fn() },
    Platform: { OS: 'ios', select: (o: any) => o.ios ?? o.default },
  };
});

// ── Imports (after mock hoisting) ─────────────────────────────────────────────
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { FREE_FEATURES, PRO_FEATURES } from '@workspace/plan-copy';
import PaywallScreen from '../app/paywall';

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Recursively search a react-test-renderer JSON tree for a text leaf. */
function treeContainsText(node: any, text: string): boolean {
  if (!node) return false;
  if (typeof node === 'string') return node === text;
  if (Array.isArray(node)) return node.some((n) => treeContainsText(n, text));
  if (node.children) return treeContainsText(node.children, text);
  return false;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('PaywallScreen — parent offers', () => {
  const subscription = require('@/lib/revenuecat').useSubscription;
  const params = require('expo-router').useLocalSearchParams;
  const baseline = subscription();
  let rendered: renderer.ReactTestRenderer | undefined;
  afterEach(async () => {
    if (rendered) await act(async () => rendered!.unmount());
    rendered = undefined;
    subscription.mockReturnValue(baseline);
    params.mockReturnValue({});
  });
  test.each([
    ['highlight', 'Share highlight reels with family and coaches'],
    ['profile', "Share your player's progress with family and coaches"],
    ['career', 'Keep every season in one career record'],
  ])('renders the %s context headline', async (context, headline) => {
    params.mockReturnValue({ context });
    await act(async () => { rendered = renderer.create(<PaywallScreen />); });
    expect(treeContainsText(rendered!.toJSON(), headline)).toBe(true);
  });
  const monthly = { identifier: '$rc_monthly', product: { priceString: '€8,99', price: 8.99, currencyCode: 'EUR' } };
  const annual = { identifier: '$rc_annual', product: { priceString: '€59,99', price: 59.99, currencyCode: 'EUR' } };
  const pass = { identifier: 'season_pass', product: { priceString: '€28,49', price: 28.49, currencyCode: 'EUR' } };
  function withPackages(packages: unknown[]) {
    subscription.mockReturnValue({ ...baseline, configured: true, offeringsIssue: null,
      offerings: { current: { identifier: 'default', availablePackages: packages } } });
  }
  test('does not show a Season Pass when it is not offered', async () => {
    withPackages([monthly, annual]);
    await act(async () => { rendered = renderer.create(<PaywallScreen />); });
    expect(rendered!.root.findAllByProps({ testID: 'plan-season-pass' })).toHaveLength(0);
    expect(treeContainsText(rendered!.toJSON(), 'Start Free Trial')).toBe(true);
  });
  test('shows the store price and replaces subscription disclosures when selected', async () => {
    withPackages([monthly, annual, pass]);
    await act(async () => { rendered = renderer.create(<PaywallScreen />); });
    await act(async () => rendered!.root.findByProps({ testID: 'plan-season-pass' }).props.onPress());
    expect(treeContainsText(rendered!.toJSON(), '€28,49')).toBe(true);
    expect(treeContainsText(rendered!.toJSON(), 'Get Season Pass')).toBe(true);
    expect(JSON.stringify(rendered!.toJSON())).not.toContain('Automatically renews');
    expect(JSON.stringify(rendered!.toJSON())).not.toContain('14-DAY FREE TRIAL');
  });
  test('keeps selected purchase terms, legal links, and restore in the fixed footer only', async () => {
    withPackages([monthly, annual, pass]);
    await act(async () => { rendered = renderer.create(<PaywallScreen />); });

    const currentTree = () => rendered!.toJSON() as any;
    const footer = () => currentTree().children.find((node: any) => node?.props?.testID === 'paywall-legal-footer');
    const scrollView = () => currentTree().children.find((node: any) => node?.type === 'ScrollView');
    expect(treeContainsText(footer(), 'Privacy Policy')).toBe(true);
    expect(treeContainsText(footer(), 'Terms of Service')).toBe(true);
    expect(treeContainsText(footer(), 'Restore purchases')).toBe(true);
    expect(treeContainsText(scrollView(), 'Privacy Policy')).toBe(false);
    expect(treeContainsText(scrollView(), 'Terms of Service')).toBe(false);
    expect(JSON.stringify(rendered!.toJSON())).not.toContain('Subscriptions renew automatically. Cancel anytime in Settings.');

    expect(JSON.stringify(footer())).toContain('14-day free trial, then €59,99 per year.');
    await act(async () => rendered!.root.findByProps({ testID: 'plan-monthly' }).props.onPress());
    expect(JSON.stringify(footer())).toContain('14-day free trial, then €8,99 per month.');

    await act(async () => rendered!.root.findByProps({ testID: 'plan-season-pass' }).props.onPress());
    expect(JSON.stringify(footer())).toContain('6 months of Pro — one payment of €28,49, no renewal and no free trial.');
    expect(JSON.stringify(footer())).not.toContain('Automatically renews');
  });
  test('silently closes when the customer cancels the store purchase sheet', async () => {
    withPackages([monthly, annual]);
    const purchase = jest.fn().mockRejectedValue({ userCancelled: true });
    subscription.mockReturnValue({ ...baseline, configured: true, offeringsIssue: null,
      offerings: { current: { identifier: 'default', availablePackages: [monthly, annual] } }, purchase });
    const alert = require('react-native').Alert.alert;
    alert.mockClear();
    await act(async () => { rendered = renderer.create(<PaywallScreen />); });
    await act(async () => rendered!.root.findByProps({ testID: 'purchase-pro' }).props.onPress());
    expect(alert).not.toHaveBeenCalled();
  });
  test('does not show raw purchase errors to customers', async () => {
    withPackages([monthly, annual]);
    const purchase = jest.fn().mockRejectedValue({ code: 'STORE_RAW_CODE', message: 'raw store details' });
    subscription.mockReturnValue({ ...baseline, configured: true, offeringsIssue: null,
      offerings: { current: { identifier: 'default', availablePackages: [monthly, annual] } }, purchase });
    const alert = require('react-native').Alert.alert;
    alert.mockClear();
    await act(async () => { rendered = renderer.create(<PaywallScreen />); });
    await act(async () => rendered!.root.findByProps({ testID: 'purchase-pro' }).props.onPress());
    expect(alert).toHaveBeenCalledWith('Purchase failed', "The purchase didn't go through. Please try again.");
    expect(JSON.stringify(rendered!.toJSON())).not.toContain('STORE_RAW_CODE');
  });
});

describe('PaywallScreen — plan-copy feature strings', () => {
  let tree: renderer.ReactTestRenderer;

  beforeAll(async () => {
    await act(async () => {
      tree = renderer.create(<PaywallScreen />);
    });
  });

  describe('FREE tier features', () => {
    FREE_FEATURES.forEach((feature) => {
      test(`renders "${feature}"`, () => {
        expect(treeContainsText(tree.toJSON(), feature)).toBe(true);
      });
    });
  });

  describe('PRO tier features', () => {
    PRO_FEATURES.forEach((feature) => {
      test(`renders "${feature}"`, () => {
        expect(treeContainsText(tree.toJSON(), feature)).toBe(true);
      });
    });
  });

  test('does not show the unavailable Premium card', () => {
    const renderedText = JSON.stringify(tree.toJSON());
    expect(renderedText).not.toContain('PREMIUM');
    expect(renderedText).not.toContain('COMING SOON');
    expect(renderedText).not.toContain('TBA');
    expect(renderedText).not.toContain('Notify Me');
  });

  test('uses customer-friendly plan loading text and retry action', () => {
    expect(treeContainsText(tree.toJSON(), 'Plans unavailable')).toBe(true);
    expect(treeContainsText(tree.toJSON(), 'Try Again')).toBe(true);
    expect(JSON.stringify(tree.toJSON())).not.toContain('RevenueCat');
    expect(JSON.stringify(tree.toJSON())).not.toContain('test build');
  });
});
