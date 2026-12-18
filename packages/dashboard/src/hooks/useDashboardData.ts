import { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import { useJuejinAuth } from '@/hooks/JuejinAuthContext';
import {
  ensureLocalRange,
  fetchUsageDataset,
  fetchUsageDatasetThin,
  isCliBackend,
  type UsageDataset,
} from '@/lib/api';
import {
  buildDashboardDataFromDataset,
  withClippedTodayHourly,
} from '@/lib/dashboard-data';
import { resolveDashboardFetchDays } from '@/lib/dashboard-fetch-days';
import {
  dashboardMockData,
  emptyDashboardData,
  type DashboardMockData,
} from '@/lib/dashboard-mock-data';
import { isMockDataEnabled } from '@/lib/env';
import { getTauriDesktopBridge } from '@/lib/tauri-desktop';
import { fingerprintUsageDataset } from '@/lib/usage-dataset-fingerprint';

export type DashboardDataSource = 'api' | 'sample';

interface DashboardDataState {
  data: DashboardMockData;
  /** Range used to build the displayed snapshot, including during revalidation. */
  dataRangeDays: number;
  source: DashboardDataSource;
  loading: boolean;
  refreshing: boolean;
  /** Local ensure+resync for an expanded today/7D/30D/90D window. */
  syncingRange: boolean;
  error: string | null;
}

export { resolveDashboardFetchDays } from '@/lib/dashboard-fetch-days';

/** Not a failure: the request succeeded but the selected range has no rows. */
export const EMPTY_RANGE_MESSAGE = '当前时间范围暂无用量记录';

/** Foreground poll interval; use setInterval (not rAF) to avoid 60Hz wakeups. */
const POLL_MS = 10_000;
// Tauri pushes data-synced on changes. Keep a slower retry for missed events.
const DESKTOP_FALLBACK_POLL_MS = 120_000;

/**
 * Load the same usage snapshot as the root page.
 *
 * Reload/poll with an unchanged fingerprint keeps the previous `data`
 * reference so Recharts / heatmap do not rebuild.
 */
export function useDashboardData(
  rangeDays: number,
  selectedDate?: string | null,
  active = true,
) {
  const mockEnabled = isMockDataEnabled();
  const cliBackend = isCliBackend();
  const { authStatus } = useJuejinAuth();
  const [revision, setRevision] = useState(0);
  const ensuredMaxDaysRef = useRef(0);
  const lastFetchedRangeDaysRef = useRef<number | null>(null);
  const lastRevisionRef = useRef<number | null>(null);
  const datasetCacheRef = useRef<UsageDataset | null>(null);
  const cachedDailyDaysRef = useRef(0);
  const cachedHourlyDaysRef = useRef(0);
  const rangeFetchInFlightRef = useRef(false);
  const lastFingerprintRef = useRef<string | null>(null);
  const completedViewRef = useRef<{
    rangeDays: number; state: DashboardDataState; fingerprint: string | null;
  } | null>(null);
  const rangeViewCacheRef = useRef<
    Map<number, { state: DashboardDataState; hourlyDays: number; fingerprint: string | null }>
  >(new Map());
  const dataRef = useRef<DashboardMockData>(
    mockEnabled ? withClippedTodayHourly(dashboardMockData) : emptyDashboardData,
  );
  const [state, setState] = useState<DashboardDataState>(() => ({
    data: mockEnabled
      ? withClippedTodayHourly(dashboardMockData)
      : emptyDashboardData,
    dataRangeDays: rangeDays,
    source: mockEnabled ? 'sample' : 'api',
    loading: true,
    refreshing: false,
    syncingRange: false,
    error: null,
  }));

  const reload = useCallback(() => {
    setRevision((current) => current + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Cleanup runs before the next effect, so only the active view owns this flag.
    rangeFetchInFlightRef.current = false;
    const fetchDays = resolveDashboardFetchDays(rangeDays, selectedDate);

    if (!cliBackend && !mockEnabled) {
      if (authStatus === 'loading') {
        setState((current) => ({
          ...current,
          loading: true,
          refreshing: false,
          syncingRange: false,
          error: null,
        }));
        return () => {
          cancelled = true;
        };
      }
      if (authStatus === 'unauthenticated') {
        setState({
          data: emptyDashboardData,
          dataRangeDays: rangeDays,
          source: 'api',
          loading: false,
          refreshing: false,
          syncingRange: false,
          error: '未登录掘金账号，请先登录后查看个人用量',
        });
        dataRef.current = emptyDashboardData;
        return () => {
          cancelled = true;
        };
      }
    }

    const needsEnsure = cliBackend && rangeDays > ensuredMaxDaysRef.current;
    const isEmpty = (data: DashboardMockData) => data === emptyDashboardData;
    const isRangeDrivenRefresh =
      lastFetchedRangeDaysRef.current != null &&
      lastFetchedRangeDaysRef.current !== rangeDays;
    const revisionChanged = lastRevisionRef.current !== revision;
    lastRevisionRef.current = revision;
    if (revisionChanged) {
      rangeViewCacheRef.current.clear();
    }
    const cachedRangeView =
      !revisionChanged && !needsEnsure
        ? rangeViewCacheRef.current.get(rangeDays)
        : undefined;
    const hasWarmRangeCache = Boolean(
      cachedRangeView &&
      cachedRangeView.hourlyDays >= fetchDays.hourlyDays &&
      cachedRangeView.state.data !== emptyDashboardData,
    );
    const hourlyAlreadyCovered =
      datasetCacheRef.current != null &&
      lastFetchedRangeDaysRef.current === rangeDays &&
      completedViewRef.current?.rangeDays === rangeDays &&
      cachedHourlyDaysRef.current >= fetchDays.hourlyDays &&
      !needsEnsure;
    if (!revisionChanged && hourlyAlreadyCovered) {
      // A pending revalidation may already have shown another range's cache.
      const completed = completedViewRef.current!.state;
      lastFingerprintRef.current = completedViewRef.current!.fingerprint;
      dataRef.current = completed.data;
      setState(completed);
      return () => {
        cancelled = true;
      };
    }
    const isHourlyExpansion =
      lastFetchedRangeDaysRef.current === rangeDays &&
      datasetCacheRef.current != null &&
      cachedDailyDaysRef.current >= fetchDays.dailyDays &&
      cachedHourlyDaysRef.current < fetchDays.hourlyDays &&
      !needsEnsure;

    rangeFetchInFlightRef.current = true;

    if (hasWarmRangeCache && cachedRangeView) {
      // Stale-while-revalidate: commit cached range immediately (0ms UI switch),
      // then silently revalidate in the background without flipping `refreshing`.
      lastFingerprintRef.current = cachedRangeView.fingerprint;
      dataRef.current = cachedRangeView.state.data;
      startTransition(() => setState(cachedRangeView.state));
    } else {
      setState((current) => {
        if (isEmpty(current.data)) {
          return {
            ...current,
            loading: true,
            refreshing: false,
            syncingRange: false,
            error: null,
          };
        }
        if (isRangeDrivenRefresh) {
          return {
            ...current,
            loading: false,
            refreshing: true,
            syncingRange: false,
            error: null,
          };
        }
        return current;
      });
    }

    const applyResult = (result: Omit<DashboardDataState, 'dataRangeDays'>) => {
      startTransition(() => {
        if (cancelled) return;
        const next = { ...result, dataRangeDays: rangeDays };
        lastFetchedRangeDaysRef.current = rangeDays;
        rangeFetchInFlightRef.current = false;
        dataRef.current = next.data;
        completedViewRef.current = { rangeDays, state: next, fingerprint: lastFingerprintRef.current };
        if (next.data !== emptyDashboardData && !next.error) {
          rangeViewCacheRef.current.set(rangeDays, {
            state: next,
            hourlyDays: fetchDays.hourlyDays,
            fingerprint: lastFingerprintRef.current,
          });
        }
        setState(next);
      });
    };

    const run = async () => {
      try {
        if (needsEnsure) {
          try {
            await ensureLocalRange(rangeDays);
          } catch (error) {
            // The observer can still display every day already collected by Desktop.
            if (!(error instanceof Error && error.message === 'OBSERVER_READ_ONLY')) throw error;
          }
          if (cancelled) return;
          ensuredMaxDaysRef.current = Math.max(
            ensuredMaxDaysRef.current,
            rangeDays,
          );
          datasetCacheRef.current = null;
          cachedDailyDaysRef.current = 0;
          cachedHourlyDaysRef.current = 0;
          lastFingerprintRef.current = null;
        }

        const canReuseDaily =
          !revisionChanged &&
          datasetCacheRef.current != null &&
          cachedDailyDaysRef.current >= fetchDays.dailyDays &&
          !needsEnsure &&
          (isRangeDrivenRefresh || isHourlyExpansion);

        const dataset = canReuseDaily
          ? await fetchUsageDatasetThin(
              datasetCacheRef.current!,
              fetchDays.breakdownDays,
              fetchDays.hourlyDays,
            )
          : await fetchUsageDataset(fetchDays);
        if (cancelled) return;
        if (!dataset) throw new Error('数据加载失败');

        datasetCacheRef.current = dataset;
        cachedHourlyDaysRef.current = fetchDays.hourlyDays;
        if (!canReuseDaily) {
          cachedDailyDaysRef.current = fetchDays.dailyDays;
        }

        const hasUsageRows = dataset.dailyRows.length > 0 || dataset.hourlyRows.length > 0;
        if (hasUsageRows) {
          const fingerprint = fingerprintUsageDataset(dataset, rangeDays);
          const prior = dataRef.current;
          if (
            fingerprint === lastFingerprintRef.current &&
            prior !== emptyDashboardData
          ) {
            startTransition(() => {
              if (cancelled) return;
              lastFetchedRangeDaysRef.current = rangeDays;
              rangeFetchInFlightRef.current = false;
              const next: DashboardDataState = {
                data: prior,
                dataRangeDays: rangeDays,
                source: 'api',
                loading: false,
                refreshing: false,
                syncingRange: false,
                error: null,
              };
              completedViewRef.current = { rangeDays, state: next, fingerprint };
              setState((current) => {
                if (
                  !current.loading &&
                  !current.refreshing &&
                  !current.syncingRange &&
                  current.data === prior &&
                  current.dataRangeDays === rangeDays &&
                  current.error == null
                ) {
                  return current;
                }
                return next;
              });
            });
            return;
          }
          lastFingerprintRef.current = fingerprint;
          applyResult({
            data: buildDashboardDataFromDataset(dataset, rangeDays),
            source: 'api',
            loading: false,
            refreshing: false,
            syncingRange: false,
            error: null,
          });
          return;
        }

        const emptyMessage = EMPTY_RANGE_MESSAGE;
        lastFingerprintRef.current = `empty|${rangeDays}`;
        if (mockEnabled) {
          applyResult({
            data: withClippedTodayHourly(dashboardMockData),
            source: 'sample',
            loading: false,
            refreshing: false,
            syncingRange: false,
            error: emptyMessage,
          });
          return;
        }

        applyResult({
          data: emptyDashboardData,
          source: 'api',
          loading: false,
          refreshing: false,
          syncingRange: false,
          error: emptyMessage,
        });
      } catch (error: unknown) {
        if (cancelled) return;
        rangeFetchInFlightRef.current = false;
        lastFingerprintRef.current = null;
        const message =
          error instanceof Error ? error.message : '数据加载失败';
        if (mockEnabled) {
          applyResult({
            data: withClippedTodayHourly(dashboardMockData),
            source: 'sample',
            loading: false,
            refreshing: false,
            syncingRange: false,
            error: message,
          });
          return;
        }

        applyResult({
          data: emptyDashboardData,
          source: 'api',
          loading: false,
          refreshing: false,
          syncingRange: false,
          error: message,
        });
      }
    };

    // Coalesce fast tab clicks before starting another aggregate request.
    const timer = setTimeout(() => void run(), isRangeDrivenRefresh ? 80 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      rangeFetchInFlightRef.current = false;
    };
  }, [rangeDays, selectedDate, revision, mockEnabled, cliBackend, authStatus]);

  useEffect(() => {
    if (!active || !isCliBackend()) return;

    const poll = () => {
      if (document.visibilityState === 'hidden') return;
      if (rangeFetchInFlightRef.current) return;
      reload();
    };
    const timer = window.setInterval(
      poll,
      getTauriDesktopBridge() ? DESKTOP_FALLBACK_POLL_MS : POLL_MS,
    );

    const onFocus = () => {
      if (document.visibilityState === 'hidden') return;
      if (rangeFetchInFlightRef.current) return;
      reload();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [active, reload]);

  return {
    ...state,
    reload,
  };
}
