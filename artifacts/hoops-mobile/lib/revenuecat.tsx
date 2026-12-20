import React, { createContext, useContext, useEffect } from 'react';
import { Platform } from 'react-native';
import Purchases from 'react-native-purchases';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { useAuth } from '@clerk/expo';
import { useGetBillingStatus, restoreSeasonPass, getGetBillingStatusQueryKey } from '@workspace/api-client-react';
import { purchaseForSignedInUser, shouldRestoreSeasonPassFromServer } from './revenuecatPurchaseIdentity';
import {
  getRevenueCatOfferingIssue,
  IOS_PRODUCT_IDS,
  PREMIUM_ENTITLEMENT,
  PRO_ENTITLEMENT,
  REVENUECAT_CURRENT_OFFERING,
  REVENUECAT_PACKAGE_IDS,
} from './revenuecatConfig';

const REVENUECAT_TEST_API_KEY = process.env.EXPO_PUBLIC_REVENUECAT_TEST_API_KEY;
const REVENUECAT_IOS_API_KEY = process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY;
const REVENUECAT_ANDROID_API_KEY = process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY;

export {
  IOS_PRODUCT_IDS,
  PREMIUM_ENTITLEMENT,
  PRO_ENTITLEMENT,
  REVENUECAT_CURRENT_OFFERING,
  REVENUECAT_PACKAGE_IDS,
} from './revenuecatConfig';

interface RevenueCatKeyResult {
  key: string | null;
  /** Human-readable source label (never includes the key value). */
  source: string;
}

function getRevenueCatApiKeyWithSource(): RevenueCatKeyResult {
  // Dev mode (Expo Go, simulator, web preview) — only the test key is needed.
  if (__DEV__ || Platform.OS === 'web' || Constants.executionEnvironment === 'storeClient') {
    if (!REVENUECAT_TEST_API_KEY) {
      return { key: null, source: 'development — EXPO_PUBLIC_REVENUECAT_TEST_API_KEY not set' };
    }
    return { key: REVENUECAT_TEST_API_KEY, source: 'development / Expo Go (EXPO_PUBLIC_REVENUECAT_TEST_API_KEY)' };
  }

  // Production iOS build — only the iOS key is required.
  if (Platform.OS === 'ios') {
    if (!REVENUECAT_IOS_API_KEY) {
      return { key: null, source: 'production iOS — EXPO_PUBLIC_REVENUECAT_IOS_API_KEY not set' };
    }
    return { key: REVENUECAT_IOS_API_KEY, source: 'production iOS (EXPO_PUBLIC_REVENUECAT_IOS_API_KEY)' };
  }

  // Production Android build — only the Android key is required.
  if (Platform.OS === 'android') {
    if (!REVENUECAT_ANDROID_API_KEY) {
      return { key: null, source: 'production Android — EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY not set' };
    }
    return { key: REVENUECAT_ANDROID_API_KEY, source: 'production Android (EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY)' };
  }

  // Unknown platform fallback.
  if (!REVENUECAT_TEST_API_KEY) {
    return { key: null, source: 'unknown platform — no RevenueCat API key available' };
  }
  return { key: REVENUECAT_TEST_API_KEY, source: 'unknown platform fallback (EXPO_PUBLIC_REVENUECAT_TEST_API_KEY)' };
}

function getRevenueCatApiKey(): string | null {
  return getRevenueCatApiKeyWithSource().key;
}

export function initializeRevenueCat() {
  const { key: apiKey, source } = getRevenueCatApiKeyWithSource();
  if (!apiKey) {
    console.warn(`[RevenueCat] Key path: ${source} — subscription features unavailable until configured.`);
    return;
  }
  console.log(`[RevenueCat] Key path: ${source}`);
  Purchases.setLogLevel(Purchases.LOG_LEVEL.WARN);
  Purchases.configure({ apiKey });
}

/**
 * Associates the RevenueCat subscriber with the signed-in Clerk user.
 * Must be called after sign-in so that server-side webhooks can map RC events
 * back to the correct user row via `app_user_id` = Clerk user ID.
 */
export async function loginRevenueCat(clerkUserId: string): Promise<void> {
  if (!getRevenueCatApiKey()) return;
  try {
    await Purchases.logIn(clerkUserId);
  } catch (err: any) {
    console.warn('[RevenueCat] logIn failed:', err?.message ?? err);
  }
}

/**
 * Unlinks the RevenueCat subscriber when the user signs out.
 * This resets to an anonymous RC user so the next person who signs in
 * on the same device gets a clean state.
 */
export async function logoutRevenueCat(): Promise<void> {
  if (!getRevenueCatApiKey()) return;
  try {
    await Purchases.logOut();
  } catch (err: any) {
    console.warn('[RevenueCat] logOut failed:', err?.message ?? err);
  }
}

// Google Play Billing can leave a request hanging with no answer (for
// example on a test build that wasn't installed from the Play Store). Give
// up after a while so the paywall shows "Try again" instead of spinning.
const REVENUECAT_TIMEOUT_MS = 15_000;
function withRevenueCatTimeout<T>(work: Promise<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out loading ${what} from the store. Check your connection and try again.`)),
      REVENUECAT_TIMEOUT_MS,
    );
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

function useSubscriptionContext() {
  const configured = !!getRevenueCatApiKey();
  const queryClient = useQueryClient();
  const { isSignedIn, userId } = useAuth();
  const serverBilling = useGetBillingStatus({ query: {
    queryKey: getGetBillingStatusQueryKey(),
    enabled: !!isSignedIn, refetchInterval: 30_000, staleTime: 15_000,
  } });

  const customerInfoQuery = useQuery({
    queryKey: ['revenuecat', 'customer-info'],
    queryFn: async () => {
      if (!configured) return null;
      return withRevenueCatTimeout(Purchases.getCustomerInfo(), 'your subscription');
    },
    staleTime: 60 * 1000,
    refetchInterval: 30_000,
    enabled: configured && !!isSignedIn,
  });

  const offeringsQuery = useQuery({
    queryKey: ['revenuecat', 'offerings'],
    queryFn: async () => {
      if (!configured) return null;
      const offerings = await withRevenueCatTimeout(Purchases.getOfferings(), 'plans');
      const current = offerings.current;
      const packageSummary = (current?.availablePackages ?? [])
        .map((pkg) => `${pkg.identifier}:${pkg.product.identifier}`)
        .join(', ');
      console.info(
        `[RevenueCat] Offering: current=${current?.identifier ?? 'none'}; packages=${packageSummary || 'none'}`,
      );
      return offerings;
    },
    staleTime: 300 * 1000,
    // One quick retry, so a hung store answer ends in "Try again" within ~30s.
    retry: 1,
  });

  const purchaseMutation = useMutation({
    mutationFn: async (packageToPurchase: any) => {
      const customerInfo = await purchaseForSignedInUser(
        userId,
        configured,
        () => Purchases.getAppUserID(),
        async clerkUserId => { await Purchases.logIn(clerkUserId); },
        async () => {
          const result = await Purchases.purchasePackage(packageToPurchase);
          return result.customerInfo;
        },
      );
      if (packageToPurchase.identifier === REVENUECAT_PACKAGE_IDS.seasonPass) {
        // A successful store payment must never be presented as a failed
        // payment merely because fulfillment is temporarily delayed.
        try { await restoreSeasonPass(); }
        catch (error) { console.warn('[RevenueCat] Season Pass paid; fulfillment pending:', (error as Error).message); }
        await queryClient.invalidateQueries({ queryKey: getGetBillingStatusQueryKey() });
        return customerInfo;
      }
      return customerInfo;
    },
    onSuccess: (customerInfo) => {
      // Immediately seed the cache so isPro flips to true before mutateAsync resolves.
      // This prevents the dashboard from briefly showing Free mode after a purchase.
      queryClient.setQueryData(['revenuecat', 'customer-info'], customerInfo);
      // Background refetch to keep the cache fresh.
      customerInfoQuery.refetch();
    },
  });

  const restoreMutation = useMutation({
    mutationFn: async () => {
      const info = await Purchases.restorePurchases();
      // Reconcile actual store history; never start a new six-month term on restore.
      if (shouldRestoreSeasonPassFromServer(Platform.OS, info.nonSubscriptionTransactions)) {
        await restoreSeasonPass();
        await Purchases.invalidateCustomerInfoCache();
        return Purchases.getCustomerInfo();
      }
      return info;
    },
    onSuccess: () => {
      customerInfoQuery.refetch();
      queryClient.invalidateQueries({ queryKey: getGetBillingStatusQueryKey() });
    },
  });

  const entitlements = Object.fromEntries(Object.entries(customerInfoQuery.data?.entitlements.active ?? {})
    .filter(([, entitlement]) => !entitlement.expirationDate || new Date(entitlement.expirationDate).getTime() > Date.now()));
  const serverPlan = serverBilling.data?.plan;
  const isPro = PRO_ENTITLEMENT in entitlements || PREMIUM_ENTITLEMENT in entitlements ||
    serverPlan === 'pro' || serverPlan === 'premium';
  const isPremium = PREMIUM_ENTITLEMENT in entitlements || serverPlan === 'premium';
  const enforceProductionIosConfig =
    !__DEV__ &&
    Platform.OS === 'ios' &&
    Constants.executionEnvironment !== 'storeClient';
  const offeringsIssue = getRevenueCatOfferingIssue({
    configured,
    isLoading: offeringsQuery.isLoading,
    error: offeringsQuery.error,
    offerings: offeringsQuery.data,
    enforceProductionIosConfig,
  });

  useEffect(() => {
    if (offeringsIssue && !offeringsQuery.isLoading) {
      console.warn(`[RevenueCat] ${offeringsIssue.title}: ${offeringsIssue.message}`);
    }
  }, [offeringsIssue?.title, offeringsIssue?.message, offeringsQuery.isLoading]);

  return {
    customerInfo: customerInfoQuery.data,
    seasonPassEnd: serverBilling.data?.seasonPassEnd ?? null,
    offerings: offeringsQuery.data,
    offeringsRefetch: offeringsQuery.refetch,
    offeringsIssue,
    isOfferingsRefetching: offeringsQuery.isFetching,
    isPro,
    isPremium,
    isSubscribed: isPro,
    isLoading: customerInfoQuery.isLoading || offeringsQuery.isLoading,
    purchase: purchaseMutation.mutateAsync,
    restore: restoreMutation.mutateAsync,
    isPurchasing: purchaseMutation.isPending,
    isRestoring: restoreMutation.isPending,
    configured,
  };
}

type SubscriptionContextValue = ReturnType<typeof useSubscriptionContext>;
const Context = createContext<SubscriptionContextValue | null>(null);

export function SubscriptionProvider({ children }: { children: React.ReactNode }) {
  const value = useSubscriptionContext();
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSubscription() {
  const ctx = useContext(Context);
  if (!ctx) throw new Error('useSubscription must be used within SubscriptionProvider');
  return ctx;
}
