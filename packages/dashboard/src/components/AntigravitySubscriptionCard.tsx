import { subscriptionApi } from '../lib/subscription-api';
import { subscriptionDetails } from '../lib/subscription-details';
import { geminiProgressMetrics } from '../lib/subscription-progress';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AntigravitySubscriptionSnapshot } from '@juejin-opensource/jusage-core/subscription/shared/antigravity-subscription';
import { SubscriptionUsageCard } from './SubscriptionUsageCard';
import { SubscriptionBrandIcon } from './SubscriptionBrandIcon';

const INITIAL_SNAPSHOT: AntigravitySubscriptionSnapshot = {
  status: 'temporarily-unavailable',
  planLabel: null,
  accountEmail: null,
  limits: [],
  fetchedAt: null,
  stale: false,
  message: null,
};

/** Antigravity (agy) local daemon & official account model quota card. */
export function AntigravitySubscriptionCard() {
  const [snapshot, setSnapshot] = useState<AntigravitySubscriptionSnapshot>(INITIAL_SNAPSHOT);
  const [loading, setLoading] = useState(true);
  const requestInFlight = useRef(false);
  const reload = useCallback(async (forceRefresh = false) => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setLoading(true);
    try {
      setSnapshot(await subscriptionApi.getAntigravitySubscription({ forceRefresh }));
    } catch {
      setSnapshot({ ...INITIAL_SNAPSHOT, message: '暂时无法读取 Antigravity 配额' });
    } finally {
      requestInFlight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    const onFocus = () => void reload();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);

  const hasAccount =
    snapshot.status !== 'not-installed' &&
    snapshot.status !== 'not-signed-in' &&
    snapshot.status !== 'custom-provider';

  return (
    <SubscriptionUsageCard
      data={{
        details: subscriptionDetails(snapshot, 'Antigravity 模型额度', '重置时间'),
        icon: <SubscriptionBrandIcon brand="antigravity" />,
        metrics: geminiProgressMetrics(snapshot),
        metricLimit: 2,
        expandMetrics: true,
        detailRows: snapshot.accountEmail
          ? [{ label: '账号', value: snapshot.accountEmail }]
          : undefined,
        planLabel: snapshot.planLabel,
        hasAccount,
        message: snapshot.message,
        stale: snapshot.stale,
        title: 'Antigravity',
      }}
      loading={loading}
      onRefresh={() => void reload(true)}
    />
  );
}
