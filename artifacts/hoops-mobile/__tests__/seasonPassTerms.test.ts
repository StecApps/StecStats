import fs from 'node:fs';
import path from 'node:path';
import { getPurchaseDisclosure, findRevenueCatPackages } from '../lib/revenuecatConfig';
import { shouldRestoreSeasonPassFromServer } from '../lib/revenuecatPurchaseIdentity';

describe('six-month Season Pass disclosures', () => {
  it('uses the localized store price, six months, no trial and no renewal', () => {
    const text = getPurchaseDisclosure('seasonPass', '€29,99');
    expect(text).toContain('6 months of Pro');
    expect(text).toContain('one payment of €29,99');
    expect(text).toContain('no renewal and no free trial');
    expect(text).toContain('adds 6 months');
    expect(text).not.toContain('this season');
  });
  it('leaves the recurring trial terms unchanged', () => {
    expect(getPurchaseDisclosure('monthly', '$9.99')).toContain('14-day free trial');
    expect(getPurchaseDisclosure('annual', '$59.99')).toContain('Automatically renews');
  });
  it('does not offer a Season Pass until configured', () => {
    expect(findRevenueCatPackages([{ identifier: '$rc_monthly' }, { identifier: '$rc_annual' }]).seasonPass).toBeNull();
  });
  it('reconciles store receipts on restore and refreshes server billing without creating another payment', () => {
    const source = fs.readFileSync(path.join(__dirname, '../lib/revenuecat.tsx'), 'utf8');
    expect(source).toContain('shouldRestoreSeasonPassFromServer(Platform.OS, info.nonSubscriptionTransactions)');
    expect(source).toContain('await restoreSeasonPass()');
    expect(source).toContain('serverPlan');
    expect(source).toContain('entitlement.expirationDate');
    expect(shouldRestoreSeasonPassFromServer('ios', [
      { productIdentifier: 'StecStatsSeasonPass' },
    ])).toBe(true);
    expect(shouldRestoreSeasonPassFromServer('ios', [
      { productIdentifier: 'some-other-product' },
    ])).toBe(false);
    expect(shouldRestoreSeasonPassFromServer('ios', [])).toBe(false);
    expect(shouldRestoreSeasonPassFromServer('android', [])).toBe(true);
  });
});
