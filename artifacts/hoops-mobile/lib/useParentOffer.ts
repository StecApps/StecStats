import { useGetBillingStatus } from '@workspace/api-client-react';

/** Only interrupt a confirmed Free user; don't misclassify loading or web-paid accounts. */
export function useParentOffer() {
  const { data } = useGetBillingStatus();
  return { isFree: data?.plan === 'free' };
}
