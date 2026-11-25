export class RevenueCatIdentityError extends Error {
  constructor(message = "We couldn't connect purchases to your account. Check your connection and try again.") {
    super(message);
    this.name = "RevenueCatIdentityError";
  }
}

/** Enforces Clerk identity before invoking the native store purchase. */
export async function purchaseForSignedInUser<T>(
  clerkUserId: string | null | undefined,
  isConfigured: boolean,
  getCurrentAppUserId: () => Promise<string>,
  logIn: (userId: string) => Promise<unknown>,
  purchase: () => Promise<T>,
): Promise<T> {
  if (!clerkUserId) {
    throw new RevenueCatIdentityError("Please sign in before making a purchase.");
  }
  if (!isConfigured) throw new RevenueCatIdentityError();

  try {
    let currentUserId = await getCurrentAppUserId();
    if (currentUserId !== clerkUserId) {
      await logIn(clerkUserId);
      currentUserId = await getCurrentAppUserId();
    }
    if (currentUserId !== clerkUserId) throw new Error("RevenueCat identity did not update");
  } catch {
    throw new RevenueCatIdentityError();
  }

  return purchase();
}

export function shouldRestoreSeasonPassFromServer(
  platform: string,
  nonSubscriptionTransactions: Array<{ productIdentifier: string }> = [],
): boolean {
  return platform === "android" || (
    platform === "ios" &&
    nonSubscriptionTransactions.some(
      transaction => transaction.productIdentifier === "StecStatsSeasonPass",
    )
  );
}
