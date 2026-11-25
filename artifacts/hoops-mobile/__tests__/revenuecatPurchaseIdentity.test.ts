import {
  purchaseForSignedInUser,
  RevenueCatIdentityError,
  shouldRestoreSeasonPassFromServer,
} from "../lib/revenuecatPurchaseIdentity";

describe("RevenueCat purchase identity guard", () => {
  test("logs in with the Clerk ID before starting the store purchase", async () => {
    let appUserId = "$RCAnonymousID:temporary";
    const getAppUserId = jest.fn(async () => appUserId);
    const logIn = jest.fn(async (userId: string) => { appUserId = userId; });
    const purchase = jest.fn(async () => "purchase-result");

    await expect(purchaseForSignedInUser(
      "user_clerk_123",
      true,
      getAppUserId,
      logIn,
      purchase,
    )).resolves.toBe("purchase-result");

    expect(logIn).toHaveBeenCalledWith("user_clerk_123");
    expect(getAppUserId).toHaveBeenCalledTimes(2);
    expect(purchase).toHaveBeenCalledTimes(1);
  });

  test("does not start the purchase when RevenueCat login fails", async () => {
    const purchase = jest.fn(async () => "must-not-run");

    await expect(purchaseForSignedInUser(
      "user_clerk_123",
      true,
      async () => "$RCAnonymousID:temporary",
      async () => { throw new Error("native failure"); },
      purchase,
    )).rejects.toMatchObject({
      name: "RevenueCatIdentityError",
      message: "We couldn't connect purchases to your account. Check your connection and try again.",
    });
    expect(purchase).not.toHaveBeenCalled();
  });

  test("requires a signed-in Clerk account and configured RevenueCat before purchase", async () => {
    const purchase = jest.fn(async () => "must-not-run");
    await expect(purchaseForSignedInUser(
      null,
      true,
      async () => "$RCAnonymousID:temporary",
      jest.fn(),
      purchase,
    )).rejects.toBeInstanceOf(RevenueCatIdentityError);
    await expect(purchaseForSignedInUser(
      "user_clerk_123",
      false,
      async () => "$RCAnonymousID:temporary",
      jest.fn(),
      purchase,
    )).rejects.toBeInstanceOf(RevenueCatIdentityError);
    expect(purchase).not.toHaveBeenCalled();
  });

  test("asks the server to restore Season Pass on Android and preserves iOS behavior", () => {
    expect(shouldRestoreSeasonPassFromServer("android")).toBe(true);
    expect(shouldRestoreSeasonPassFromServer("ios", [
      { productIdentifier: "StecStatsSeasonPass" },
    ])).toBe(true);
    expect(shouldRestoreSeasonPassFromServer("ios", [])).toBe(false);
  });
});
