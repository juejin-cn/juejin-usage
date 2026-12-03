import { subscriptionApi } from '../lib/subscription-api';
import { codexSubscriptionDetails } from '../lib/codex-subscription-details';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PlayingCardsFan } from 'lucide-react';
import { codexRemainingPercent, type CodexSubscriptionSnapshot } from '@juejin-opensource/jusage-core/subscription/shared/codex-subscription';
import {
  INITIAL_CODEX_SUBSCRIPTION_STATE,
  shouldRefreshCodexOnFocus,
  updateCodexSubscriptionState,
} from '../lib/codex-subscription-state';
import { SubscriptionUsageCard } from './SubscriptionUsageCard';
import { SubscriptionBrandIcon } from './SubscriptionBrandIcon';

const UNAVAILABLE_SNAPSHOT: CodexSubscriptionSnapshot = {
  status: 'unavailable',
  hasAccount: false,
  fetchedAt: null,
  stale: false,
  planLabel: null,
  fiveHour: null,
  weekly: null,
  message: '暂时无法读取 Codex 订阅额度，请稍后重试',
};

/** Compact local ChatGPT/Codex allowance summary for macOS desktop surfaces. */
export function CodexSubscriptionCard() {
  const [state, setState] = useState(INITIAL_CODEX_SUBSCRIPTION_STATE);
  const [loading, setLoading] = useState(true);
  const requestInFlight = useRef(false);
  const refreshOnFocus = useRef(true);
  const hasAccount = useRef(false);

  const reload = useCallback(async (forceRefresh = false) => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setLoading(true);
    let next: CodexSubscriptionSnapshot;
    try {
      next = await subscriptionApi.getCodexSubscription({ forceRefresh });
    } catch {
      next = { ...UNAVAILABLE_SNAPSHOT, hasAccount: hasAccount.current };
    }
    hasAccount.current = next.hasAccount;
    refreshOnFocus.current = shouldRefreshCodexOnFocus(next);
    setState((previous) => updateCodexSubscriptionState(previous, next, Date.now()));
    requestInFlight.current = false;
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
    const onFocus = () => {
      if (refreshOnFocus.current) void reload();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);

  const { snapshot } = state;
  if (!snapshot) return null;
  const failed = snapshot.message !== null;
  const stale = snapshot.stale;

  const hasQuotaWindow = Boolean(
    snapshot.fiveHour || snapshot.weekly || snapshot.monthly || snapshot.extraWindows?.length,
  );

  return (
    <SubscriptionUsageCard
      data={{
        detailRows: hasQuotaWindow || snapshot.credits || snapshot.resetCredits ? codexSubscriptionDetails(snapshot) : undefined,
        headerAccessory: snapshot.resetCredits ? (
          <span
            aria-label={`重置卡 ${snapshot.resetCredits.availableCount} 张`}
            title={`重置卡 ${snapshot.resetCredits.availableCount} 张`}
            className="inline-flex h-4.5 shrink-0 items-center gap-1 rounded-full bg-default px-1.5 text-xs leading-4 tabular-nums text-muted"
          >
            <PlayingCardsFan aria-hidden="true" className="size-3" />
            x{snapshot.resetCredits.availableCount}
          </span>
        ) : undefined,
        icon: <SubscriptionBrandIcon brand="codex" />,
        metrics: [
          {
            color: '#7dcf00',
            label: '5h',
            remainingPercent: snapshot.fiveHour
              ? codexRemainingPercent(snapshot.fiveHour.usedPercent)
              : null,
            resetsAt: snapshot.fiveHour?.resetsAt,
          },
          {
            color: '#2b7eff',
            label: '7d',
            remainingPercent: snapshot.weekly
              ? codexRemainingPercent(snapshot.weekly.usedPercent)
              : null,
            resetsAt: snapshot.weekly?.resetsAt,
          },
          ...(snapshot.monthly
            ? [{
                color: '#2b7eff',
                label: '30d',
                remainingPercent: codexRemainingPercent(snapshot.monthly.usedPercent),
                resetsAt: snapshot.monthly.resetsAt,
              }]
            : []),
          ...(snapshot.extraWindows ?? []).map((window) => ({
            color: '#2b7eff',
            label: window.label,
            remainingPercent: codexRemainingPercent(window.usedPercent),
            resetsAt: window.resetsAt,
          })),
        ],
        planLabel: snapshot.planLabel,
        hasAccount: snapshot.hasAccount || failed,
        message: failed ? (snapshot.message ?? UNAVAILABLE_SNAPSHOT.message) : null,
        stale,
        title: 'Codex',
      }}
      loading={loading}
      onRefresh={() => void reload(true)}
    />
  );
}
