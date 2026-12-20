import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Alert,
  Platform,
  Linking,
} from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { useColors } from '@/hooks/useColors';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useSubscription, PRO_ENTITLEMENT, PREMIUM_ENTITLEMENT } from '@/lib/revenuecat';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { tekoStyle } from '@/lib/tekoStyle';
import { Image } from 'expo-image';
import { useQueryClient } from '@tanstack/react-query';
import { getGetBillingStatusQueryKey } from '@workspace/api-client-react';
import { findRevenueCatPackages, selectRevenueCatPackage, getPurchaseDisclosure, type PurchaseChoice } from '@/lib/revenuecatConfig';
import { RevenueCatIdentityError } from '@/lib/revenuecatPurchaseIdentity';

import { FREE_FEATURES, PRO_FEATURES, getPaywallCopy } from '@workspace/plan-copy';

export default function PaywallScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { context } = useLocalSearchParams<{ context?: string }>();
  const copy = getPaywallCopy(context);
  const queryClient = useQueryClient();
  const {
    offerings,
    offeringsRefetch,
    offeringsIssue,
    isOfferingsRefetching,
    purchase,
    restore,
    isPurchasing,
    isRestoring,
    isPro,
    seasonPassEnd,
    configured,
    isLoading,
  } =
    useSubscription();

  const [billingPeriod, setBillingPeriod] = useState<PurchaseChoice>('annual');
  const [isVerifying, setIsVerifying] = useState(false);

  // Keep a ref so the async verification loop can read the latest isPro value.
  const isProRef = useRef(isPro);
  useEffect(() => { isProRef.current = isPro; }, [isPro]);
  const currentOffering = offerings?.current;
  const packages = currentOffering?.availablePackages ?? [];

  const { monthly: monthlyPkg, annual: annualPkg, seasonPass: seasonPkg } = findRevenueCatPackages(packages);
  const hasAnnual  = !!annualPkg;
  useEffect(() => {
    if (billingPeriod === 'seasonPass' && !seasonPkg) setBillingPeriod('annual');
  }, [billingPeriod, seasonPkg]);

  // Pick active package based on toggle; default to annual when available
  const activePkg = selectRevenueCatPackage(packages, billingPeriod);
  const isSeasonPass = !!seasonPkg && activePkg === seasonPkg;
  const selectedChoice = isSeasonPass ? 'seasonPass' : activePkg === annualPkg ? 'annual' : 'monthly';

  // Derive the price string shown in the card
  const proPrice = activePkg?.product?.priceString ?? '';

  // Monthly equivalent for annual plan (annualPkg.product.price / 12)
  const annualMonthlyEquiv = (() => {
    const annualPrice = annualPkg?.product?.price;
    if (!annualPrice) return null;
    try {
      return `~${new Intl.NumberFormat(undefined, { style: 'currency', currency: annualPkg!.product.currencyCode }).format(annualPrice / 12)}`;
    } catch { return null; }
  })();
  const annualSavings = (() => {
    if (!annualPkg || !monthlyPkg) return null;
    const annual  = annualPkg?.product?.price ?? 0;
    const monthly = monthlyPkg?.product?.price ?? 0;
    if (!annual || !monthly) return null;
    const saved = Math.round((1 - annual / (monthly * 12)) * 100);
    return saved > 0 ? `Save ${saved}%` : null;
  })();

  async function handlePurchase() {
    if (!activePkg) return;
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      await purchase(activePkg);
      // Invalidate the server-side billing status in parallel.
      queryClient.invalidateQueries({ queryKey: getGetBillingStatusQueryKey() });
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

      // Show a "Verifying your subscription…" overlay and wait for isPro to
      // flip to true (the cache was already seeded by onSuccess in revenuecat.tsx,
      // so this is usually instantaneous). Cap the wait at 2 s to avoid hanging.
      setIsVerifying(true);
      await new Promise<void>((resolve) => {
        const deadline = Date.now() + 2000;
        const tick = () => {
          if (isProRef.current || Date.now() >= deadline) {
            resolve();
          } else {
            setTimeout(tick, 50);
          }
        };
        tick();
      });

      if (isSeasonPass && !isProRef.current) {
        Alert.alert('Purchase received', 'Your purchase was received. Your 6 months of Pro are being activated. Please allow a moment; you can use Restore Purchases if access has not appeared.', [
          { text: 'OK', onPress: () => router.back() },
        ]);
      } else {
        router.back();
      }
    } catch (err: any) {
      if (err?.userCancelled) return;
      if (err instanceof RevenueCatIdentityError) {
        Alert.alert('Account connection failed', err.message);
        return;
      }
      Alert.alert(
        'Purchase failed',
        "The purchase didn't go through. Please try again.",
      );
    } finally {
      setIsVerifying(false);
    }
  }

  async function handleRestore() {
    try {
      const customerInfo = await restore();
      queryClient.invalidateQueries({ queryKey: getGetBillingStatusQueryKey() });
      const activeEntitlements = customerInfo?.entitlements.active ?? {};
      const isNowPro =
        PRO_ENTITLEMENT in activeEntitlements || PREMIUM_ENTITLEMENT in activeEntitlements;
      if (isNowPro) {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        Alert.alert('Purchases restored', 'Your Pro access has been restored.', [
          { text: 'OK', onPress: () => router.back() },
        ]);
      } else {
        Alert.alert(
          'No active subscription',
          'No active Pro subscription was found to restore.',
        );
      }
    } catch {
      Alert.alert('Restore failed', 'Unable to restore purchases. Please try again.');
    }
  }

  const styles = makeStyles(colors, insets);

  // proPrice and activePkg are derived above from billingPeriod state

  return (
    <View style={styles.root}>
      {/* Verifying overlay — shown briefly after a successful purchase while
          the entitlement cache propagates, so the coach never sees a Free flash. */}
      {isVerifying && (
        <View style={styles.verifyingOverlay}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={[styles.verifyingText, { color: colors.foreground }]}>
            Verifying your purchase…
          </Text>
        </View>
      )}

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        {/* Close */}
        <TouchableOpacity onPress={() => router.back()} style={styles.closeBtn}>
          <Ionicons name="close" size={22} color={colors.mutedForeground} />
        </TouchableOpacity>

        {/* Hero */}
        <View style={styles.hero}>
          <Image
            source={require('@/assets/images/logo.png')}
            style={styles.heroLogo}
            contentFit="contain"
          />
          <Text style={styles.heroTitle}>{copy.headline}</Text>
          <Text style={styles.heroSub}>
            Start free. Keep your player's career stats, share highlight reels with family, and bring relatives closer with live streams.
          </Text>
        </View>

        {/* FREE tier */}
        <View style={[styles.tierCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.tierHeader}>
            <Text style={[styles.tierName, { color: colors.foreground }]}>FREE</Text>
            <Text style={[styles.tierPrice, { color: colors.foreground }]}>
              $0 <Text style={[styles.tierPriceSub, { color: colors.mutedForeground }]}>/ forever</Text>
            </Text>
          </View>
          {FREE_FEATURES.map((f) => (
            <View key={f} style={styles.featureRow}>
              <Ionicons name="checkmark" size={14} color={colors.mutedForeground} />
              <Text style={[styles.featureText, { color: colors.mutedForeground }]}>{f}</Text>
            </View>
          ))}
          <TouchableOpacity
            onPress={() => router.back()}
            style={[styles.freeCta, { borderColor: colors.border }]}
          >
            <Text style={[styles.freeCtaText, { color: colors.mutedForeground }]}>Go to Dashboard</Text>
          </TouchableOpacity>
        </View>

        {/* Billing period toggle — only shown if RevenueCat has annual packages */}
        {(hasAnnual || seasonPkg) && (
          <View style={[styles.periodToggle, { backgroundColor: colors.muted, borderColor: colors.border }]}>
            <TouchableOpacity
              testID="plan-monthly"
              onPress={() => setBillingPeriod('monthly')}
              style={[styles.periodBtn, billingPeriod === 'monthly' && { backgroundColor: colors.card }]}
              activeOpacity={0.8}
            >
              <Text style={[styles.periodBtnText, { color: billingPeriod === 'monthly' ? colors.foreground : colors.mutedForeground }]}>
                Monthly
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="plan-annual"
              onPress={() => setBillingPeriod('annual')}
              style={[styles.periodBtn, billingPeriod === 'annual' && { backgroundColor: colors.card }]}
              activeOpacity={0.8}
            >
              <Text style={[styles.periodBtnText, { color: billingPeriod === 'annual' ? colors.foreground : colors.mutedForeground }]}>
                Annual
              </Text>
              {annualSavings && (
                <View style={[styles.savingsBadge, { backgroundColor: colors.primary }]}>
                  <Text style={styles.savingsBadgeText}>{annualSavings}</Text>
                </View>
              )}
            </TouchableOpacity>
            {seasonPkg && (
              <TouchableOpacity
                testID="plan-season-pass"
                accessibilityRole="button"
                accessibilityState={{ selected: isSeasonPass }}
                onPress={() => setBillingPeriod('seasonPass')}
                style={[styles.periodBtn, { flexDirection: 'column' }, isSeasonPass && { backgroundColor: colors.card }]}
              >
                <Text style={[styles.periodBtnText, { color: isSeasonPass ? colors.foreground : colors.mutedForeground }]}>Season Pass</Text>
                <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>{seasonPkg.product.priceString}</Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* PRO tier */}
        <View style={[styles.tierCard, styles.proCard, { backgroundColor: colors.card, borderColor: colors.primary }]}>
          {/* Badge */}
          <View style={[styles.trialBadge, { backgroundColor: colors.primary }]}>
            <Text style={styles.trialBadgeText}>{isSeasonPass ? 'SEASON PASS' : '14-DAY FREE TRIAL'}</Text>
          </View>

          <View style={styles.tierHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Ionicons name="flash" size={18} color={colors.primary} />
              <Text style={[styles.tierName, { color: colors.primary }]}>PRO</Text>
            </View>
            {configured ? (
              isLoading ? (
                <ActivityIndicator size="small" color={colors.foreground} />
              ) : selectedChoice === 'annual' && annualMonthlyEquiv ? (
                <Text style={[styles.tierPriceSub, { color: colors.mutedForeground, textAlign: 'right' }]}>
                  <Text style={[styles.tierPrice, { color: colors.foreground }]}>{annualMonthlyEquiv}</Text>
                  {' / mo\n'}
                  <Text style={{ fontSize: 12 }}>{proPrice} billed annually</Text>
                </Text>
              ) : activePkg ? (
                <Text style={[styles.tierPrice, { color: colors.foreground }]}>
                  {proPrice}{' '}
                  <Text style={[styles.tierPriceSub, { color: colors.mutedForeground }]}>
                    {isSeasonPass ? 'one payment' : '/ month'}
                  </Text>
                </Text>
              ) : null
            ) : (
              <Text style={[styles.tierPrice, { color: colors.foreground }]}>
                <Text style={[styles.tierPriceSub, { color: colors.mutedForeground }]}>Store price unavailable</Text>
              </Text>
            )}
          </View>

          {PRO_FEATURES.map((feature, index) => {
            const f = index === 0 ? copy.firstFeature : feature;
            return (
            <View key={f} style={styles.featureRow}>
              <Ionicons name="checkmark-circle" size={14} color={colors.primary} />
              <Text style={[styles.featureText, { color: colors.foreground }]}>{f}</Text>
            </View>
          ); })}
          {isSeasonPass && <Text style={[styles.legal, { color: colors.mutedForeground }]}>6 months of Pro · one payment · no renewal · no free trial</Text>}
          {isSeasonPass && seasonPassEnd && <Text style={[styles.legal, { color: colors.mutedForeground }]}>
            Current Season Pass ends {new Date(seasonPassEnd).toLocaleDateString()}. Another purchase adds 6 months.
          </Text>}

          {configured && isLoading ? (
            <View style={[styles.proCta, { backgroundColor: colors.primary, opacity: 0.7 }]}>
              <ActivityIndicator color="#fff" />
            </View>
          ) : configured && activePkg && !offeringsIssue ? (
            <TouchableOpacity
              testID="purchase-pro"
              onPress={handlePurchase}
              disabled={isPurchasing}
              activeOpacity={0.8}
              style={[styles.proCta, { backgroundColor: colors.primary, opacity: isPurchasing ? 0.7 : 1 }]}
            >
              {isPurchasing ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.proCtaText}>{isSeasonPass ? 'Get Season Pass' : 'Start Free Trial'}</Text>
              )}
            </TouchableOpacity>
          ) : (
            <View style={{ gap: 6 }}>
              <TouchableOpacity
                testID="retry-plan-load"
                onPress={() => offeringsRefetch()}
                disabled={isOfferingsRefetching}
                style={[styles.proCta, { backgroundColor: colors.muted, opacity: 0.9 }]}
                activeOpacity={0.7}
              >
                {isOfferingsRefetching ? (
                  <ActivityIndicator color={colors.mutedForeground} />
                ) : (
                  <Text style={[styles.proCtaText, { color: colors.mutedForeground }]}>Try Again</Text>
                )}
              </TouchableOpacity>
              <Text style={[styles.diagnosticTitle, { color: colors.foreground }]}>
                {offeringsIssue?.title ?? 'Plans unavailable'}
              </Text>
              <Text style={[styles.unconfiguredNote, { color: colors.mutedForeground }]}>
                {offeringsIssue?.message ?? "Plans couldn't load. Check your connection and try again."}
              </Text>
            </View>
          )}
        </View>

      </ScrollView>

      {/* Fixed Apple-required disclosures and restore action. These remain
          visible while the plan content above scrolls. */}
      <View testID="paywall-legal-footer" style={[styles.footer, { paddingBottom: insets.bottom + 12 }]}>
        <Text testID="purchase-disclosure" style={[styles.legal, { color: colors.mutedForeground }]}>
          {getPurchaseDisclosure(selectedChoice, proPrice || 'the store price shown at checkout')}
        </Text>

        <View style={styles.legalLinks}>
          <TouchableOpacity
            style={styles.legalLinkButton}
            onPress={() => {
              const domain = process.env.EXPO_PUBLIC_DOMAIN ?? 'stecstats.com';
              WebBrowser.openBrowserAsync(`https://${domain}/privacy`);
            }}
          >
            <Text style={[styles.legalLink, { color: colors.mutedForeground }]}>Privacy Policy</Text>
          </TouchableOpacity>
          <Text style={[styles.legalLinkSep, { color: colors.mutedForeground }]}>·</Text>
          <TouchableOpacity
            style={styles.legalLinkButton}
            onPress={() => {
              const domain = process.env.EXPO_PUBLIC_DOMAIN ?? 'stecstats.com';
              WebBrowser.openBrowserAsync(`https://${domain}/terms`);
            }}
          >
            <Text style={[styles.legalLink, { color: colors.mutedForeground }]}>Terms of Service</Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity
          onPress={handleRestore}
          disabled={isRestoring}
          style={styles.restoreBtn}
          accessibilityRole="button"
        >
          {isRestoring ? (
            <ActivityIndicator color={colors.mutedForeground} size="small" />
          ) : (
            <Text style={[styles.restoreText, { color: colors.mutedForeground }]}>
              Restore purchases
            </Text>
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
}

function makeStyles(colors: any, insets: any) {
  return StyleSheet.create({
    // The status-bar inset sits on the root, outside the scroll view, so the
    // headline can't scroll up under a see-through Android status bar or the
    // camera cutout.
    root: {
      flex: 1,
      backgroundColor: colors.background,
      paddingTop: Platform.OS === 'web' ? 0 : insets.top,
    },
    scrollView: { flex: 1 },
    content: {
      paddingTop: Platform.OS === 'web' ? insets.top + 67 : 8,
      paddingHorizontal: 16,
      paddingBottom: 20,
      gap: 12,
    },
    closeBtn: { alignSelf: 'flex-end', padding: 4 },
    hero: { alignItems: 'center', paddingVertical: 8 },
    heroLogo: { width: 180, height: 42, marginBottom: 12 },
    heroTitle: {
      ...tekoStyle(28),
      color: colors.foreground,
      textAlign: 'center',
      marginBottom: 6,
      textTransform: 'uppercase',
      letterSpacing: 1,
    },
    heroSub: {
      fontSize: 14,
      color: colors.mutedForeground,
      textAlign: 'center',
      lineHeight: 20,
      fontFamily: 'Inter_400Regular',
    },
    tierCard: {
      borderRadius: 14,
      borderWidth: 1.5,
      padding: 16,
      gap: 8,
      position: 'relative',
    },
    proCard: {
      borderWidth: 2,
    },
    tierHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 4,
    },
    tierName: {
      ...tekoStyle(22),
      letterSpacing: 1,
    },
    tierPrice: {
      ...tekoStyle(24),
    },
    tierPriceSub: {
      fontSize: 14,
      fontFamily: 'Inter_400Regular',
    },
    featureRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
    },
    featureText: {
      flex: 1,
      fontSize: 14,
      fontFamily: 'Inter_400Regular',
      lineHeight: 20,
    },
    freeCta: {
      marginTop: 8,
      height: 44,
      borderRadius: 10,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    freeCtaText: {
      fontSize: 14,
      fontFamily: 'Inter_600SemiBold',
      textTransform: 'uppercase',
      letterSpacing: 0.5,
    },
    proCta: {
      marginTop: 8,
      height: 50,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    proCtaText: {
      fontSize: 16,
      fontFamily: 'Inter_700Bold',
      color: '#fff',
    },
    diagnosticTitle: {
      fontSize: 14,
      fontFamily: 'Inter_600SemiBold',
      textAlign: 'center',
    },
    trialBadge: {
      position: 'absolute',
      top: -1,
      right: 16,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderBottomLeftRadius: 8,
      borderBottomRightRadius: 8,
    },
    trialBadgeText: {
      fontSize: 10,
      fontFamily: 'Inter_700Bold',
      color: '#fff',
      letterSpacing: 0.5,
    },
    footer: {
      paddingHorizontal: 20,
      paddingTop: 8,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      gap: 5,
      alignItems: 'stretch',
      flexShrink: 0,
    },
    restoreBtn: { minHeight: 40, alignItems: 'center', justifyContent: 'center' },
    restoreText: { fontSize: 14, fontFamily: 'Inter_400Regular' },
    legal: {
      fontSize: 11,
      textAlign: 'center',
      fontFamily: 'Inter_400Regular',
      lineHeight: 14,
      flexShrink: 1,
    },
    unconfiguredNote: {
      fontSize: 12,
      textAlign: 'center',
      fontFamily: 'Inter_400Regular',
      lineHeight: 17,
    },
    verifyingOverlay: {
      ...StyleSheet.absoluteFillObject,
      zIndex: 100,
      backgroundColor: 'rgba(0,0,0,0.6)',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 16,
    },
    verifyingText: {
      fontSize: 16,
      fontFamily: 'Inter_600SemiBold',
      textAlign: 'center',
    },
    periodToggle: {
      flexDirection: 'row',
      borderRadius: 12,
      borderWidth: 1,
      padding: 4,
      gap: 4,
    },
    periodBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 10,
      borderRadius: 9,
    },
    periodBtnText: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
    savingsBadge: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 6,
    },
    savingsBadgeText: { fontSize: 10, fontFamily: 'Inter_700Bold', color: '#fff' },
    legalLinks: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 8,
      minHeight: 20,
    },
    legalLinkButton: { minHeight: 32, justifyContent: 'center' },
    legalLink: {
      fontSize: 12,
      fontFamily: 'Inter_400Regular',
      textDecorationLine: 'underline',
    },
    legalLinkSep: {
      fontSize: 12,
      fontFamily: 'Inter_400Regular',
    },
  });
}
