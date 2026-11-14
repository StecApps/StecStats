export const REVENUECAT_CURRENT_OFFERING = 'default';
export const PRO_ENTITLEMENT = 'pro';
export const PREMIUM_ENTITLEMENT = 'premium';

export const REVENUECAT_PACKAGE_IDS = {
  monthly: '$rc_monthly',
  annual: '$rc_annual',
  seasonPass: 'season_pass',
} as const;

export const IOS_PRODUCT_IDS = {
  monthly: 'StecStats',
  annual: 'StecStatsAnnual',
} as const;

type PackageLike = {
  identifier?: string | null;
  packageType?: string | null;
  product?: {
    identifier?: string | null;
    price?: number;
    priceString?: string;
  } | null;
};

type OfferingsLike = {
  current?: {
    identifier?: string | null;
    availablePackages?: PackageLike[] | null;
  } | null;
};

export interface RevenueCatOfferingIssue {
  title: string;
  message: string;
}

export function findRevenueCatPackages<T extends PackageLike>(packages: T[]): {
  monthly: T | null;
  annual: T | null;
  seasonPass: T | null;
} {
  const monthly =
    packages.find((pkg) => pkg.identifier === REVENUECAT_PACKAGE_IDS.monthly) ??
    packages.find((pkg) => pkg.packageType === 'MONTHLY') ??
    null;
  const annual =
    packages.find((pkg) => pkg.identifier === REVENUECAT_PACKAGE_IDS.annual) ??
    packages.find((pkg) => pkg.packageType === 'ANNUAL') ??
    null;

  const seasonPass = packages.find(pkg => pkg.identifier === REVENUECAT_PACKAGE_IDS.seasonPass) ?? null;
  return { monthly, annual, seasonPass };
}

export type PurchaseChoice = 'monthly' | 'annual' | 'seasonPass';

export function selectRevenueCatPackage<T extends PackageLike>(packages: T[], choice: PurchaseChoice): T | null {
  const options = findRevenueCatPackages(packages);
  if (choice === 'seasonPass') return options.seasonPass ?? options.annual ?? options.monthly;
  return choice === 'annual' ? options.annual ?? options.monthly : options.monthly;
}

export function getPurchaseDisclosure(choice: PurchaseChoice, price: string) {
  return choice === 'seasonPass'
    ? `6 months of Pro — one payment of ${price}, no renewal and no free trial. Starts on purchase; if your Season Pass is active, adds 6 months to its end date.`
    : `14-day free trial, then ${price} per ${choice === 'annual' ? 'year' : 'month'}. Automatically renews unless canceled at least 24 hours before the end of the current period. Payment will be charged to your store account. Manage or cancel in your account settings.`;
}

export function getRevenueCatOfferingIssue({
  configured,
  isLoading,
  error,
  offerings,
  enforceProductionIosConfig,
}: {
  configured: boolean;
  isLoading: boolean;
  error: unknown;
  offerings: OfferingsLike | null | undefined;
  enforceProductionIosConfig: boolean;
}): RevenueCatOfferingIssue | null {
  if (!configured) {
    return {
      title: 'Plans unavailable',
      message: "Plans aren't available right now. Please try again later.",
    };
  }

  if (isLoading) return null;

  if (error) {
    return {
      title: "Plans couldn't load",
      message: 'Check your connection and try again.',
    };
  }

  const current = offerings?.current;
  if (!current) {
    return {
      title: 'Plans unavailable',
      message: "Plans aren't available right now. Please try again later.",
    };
  }

  const packages = current.availablePackages ?? [];
  if (packages.length === 0) {
    return {
      title: 'Plans unavailable',
      message: "Plans aren't available right now. Please try again later.",
    };
  }

  const { monthly, annual } = findRevenueCatPackages(packages);
  if (!monthly || !annual) {
    return {
      title: 'Plans unavailable',
      message: "Plans aren't available right now. Please try again later.",
    };
  }

  if (enforceProductionIosConfig) {
    if (current.identifier !== REVENUECAT_CURRENT_OFFERING) {
      return {
        title: 'Plans unavailable',
        message: "Plans aren't available right now. Please try again later.",
      };
    }

    const mismatches = [
      monthly.product?.identifier === IOS_PRODUCT_IDS.monthly
        ? null
        : `${REVENUECAT_PACKAGE_IDS.monthly} → ${IOS_PRODUCT_IDS.monthly}`,
      annual.product?.identifier === IOS_PRODUCT_IDS.annual
        ? null
        : `${REVENUECAT_PACKAGE_IDS.annual} → ${IOS_PRODUCT_IDS.annual}`,
    ].filter(Boolean);

    if (mismatches.length > 0) {
      return {
        title: 'Plans unavailable',
        message: "Plans aren't available right now. Please try again later.",
      };
    }
  }

  return null;
}