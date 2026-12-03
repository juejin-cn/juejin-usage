import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  MAX_LOOKBACK_DAYS,
  WEB_MAX_LOOKBACK_DAYS,
  resolveDashboardQueryWindow,
  type DashboardQueryWindow,
} from '@/lib/dashboard-range';
import {
  dashboardMockData,
  emptyDashboardData,
  type DashboardMockData,
} from '@/lib/dashboard-mock-data';
import { isMockDataEnabled } from '@/lib/env';
import { addLocalDays, localDateNow } from '@/lib/stats-timezone';
import { fingerprintUsageDataset } from '@/lib/usage-dataset-fingerprint';

export type DashboardDataSource = 'api' | 'sample';

interface DashboardDataState {
  data: DashboardMockData;
  source: DashboardDataSource;
  loading: boolean;
  refreshing: boolean;
  /** Local ensure+resync for an expanded today/7D/30D/90D window. */
  syncingRange: boolean;
  error: string | null;
}

export { resolveDashboardFetchDays } from '@/lib/dashboard-fetch-days';

/** Foreground poll interval; use setInterval (not rAF) to avoid 60Hz wakeups. */
const POLL_MS = 10_000;

/**
 * Load the same usage snapshot as the root page.
 *
 * Reload/poll with an unchanged fingerprint keeps the previous `data`
 * reference so Recharts / heatmap do not rebuild.
 */
export function useDashboardData(
  range: number | DashboardQueryWindow,
  selectedDate?: string | null,
) {
  const mockEnabled = isMockDataEnabled();
  const cliBackend = isCliBackend();
  const maxLookbackDays = cliBackend ? MAX_LOOKBACK_DAYS : WEB_MAX_LOOKBACK_DAYS;
  const queryWindow = useMemo(() => {
    if (typeof range === 'number') return range;
    const lookbackDays = Math.min(range.lookbackDays, maxLookbackDays);
    return lookbackDays === range.lookbackDays
      ? range
      : { ...range, lookbackDays };
  }, [maxLookbackDays, range]);
  // Preset/总计 windows follow the calendar; custom ranges keep their end date.
  const today = localDateNow();
  const liveWindow = useMemo(() => {
    if (typeof queryWindow === 'number') return queryWindow;
    return resolveDashboardQueryWindow(
      queryWindow.range,
      queryWindow.range === 'custom'
        ? { from: queryWindow.from, to: queryWindow.to }
        : null,
      undefined,
      { maxLookbackDays },
    );
  }, [maxLookbackDays, queryWindow, today]);
  const rangeDays = typeof liveWindow === 'number' ? liveWindow : liveWindow.days;
  const lookbackDays =
    typeof liveWindow === 'number' ? liveWindow : liveWindow.lookbackDays;
  const windowKey =
    typeof liveWindow === 'number'
      ? `days:${liveWindow}`
      : `${liveWindow.range}:${liveWindow.from}:${liveWindow.to}`;
  const toDate = typeof liveWindow === 'number' ? undefined : liveWindow.to;
  const isPreset = typeof liveWindow === 'number' || (
    liveWindow.range !== 'custom' && liveWindow.range !== 'all'
  );
  const activeRangeWindow = useMemo<DashboardQueryWindow>(() => {
    if (typeof liveWindow !== 'number') return liveWindow;
    const days = Math.max(1, liveWindow);
    return {
      range: 'custom',
      from: addLocalDays(today, -(days - 1)),
      to: today,
      all: false,
      days,
      lookbackDays: days,
    };
  }, [liveWindow, today]);
  const { authStatus } = useJuejinAuth();
  const [revision, setRevision] = useState(0);
  const ensuredMaxDaysRef = useRef(0);
  const lastFetchedWindowKeyRef = useRef<string | null>(null);
  const lastRevisionRef = useRef<number | null>(null);
  const datasetCacheRef = useRef<UsageDataset | null>(null);
  const cachedDailyDaysRef = useRef(0);
  const cachedHourlyDaysRef = useRef(0);
  const rangeFetchInFlightRef = useRef(false);
  const lastFingerprintRef = useRef<string | null>(null);
  const completedViewRef = useRef<{ windowKey: string; state: DashboardDataState } | null>(null);
  const dataRef = useRef<DashboardMockData>(
    mockEnabled ? withClippedTodayHourly(dashboardMockData) : emptyDashboardData,
  );
  const [state, setState] = useState<DashboardDataState>(() => ({
    data: mockEnabled
      ? withClippedTodayHourly(dashboardMockData)
      : emptyDashboardData,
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
    const fetchDays = resolveDashboardFetchDays(
      typeof liveWindow === 'number'
        ? liveWindow
        : isPreset
          ? liveWindow.days
          : {
              lookbackDays,
              days: rangeDays,
              ...(toDate ? { to: toDate } : {}),
              all: liveWindow.all,
            },
      selectedDate,
    );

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

    const needsEnsure = cliBackend && lookbackDays > ensuredMaxDaysRef.current;
    const isEmpty = (data: DashboardMockData) => data === emptyDashboardData;
    const isRangeDrivenRefresh =
      lastFetchedWindowKeyRef.current != null &&
      lastFetchedWindowKeyRef.current !== windowKey;
    const revisionChanged = lastRevisionRef.current !== revision;
    lastRevisionRef.current = revision;
    const hourlyAlreadyCovered =
      datasetCacheRef.current != null &&
      lastFetchedWindowKeyRef.current === windowKey &&
      completedViewRef.current?.windowKey === windowKey &&
      cachedHourlyDaysRef.current >= fetchDays.hourlyDays &&
      !needsEnsure;
    if (!revisionChanged && hourlyAlreadyCovered) {
      // A pending revalidation may already have shown another range's cache.
      const completed = completedViewRef.current!.state;
      dataRef.current = completed.data;
      setState(completed);
      return () => {
        cancelled = true;
      };
    }
    const isHourlyExpansion =
      lastFetchedWindowKeyRef.current === windowKey &&
      datasetCacheRef.current != null &&
      cachedDailyDaysRef.current >= fetchDays.dailyDays &&
      cachedHourlyDaysRef.current < fetchDays.hourlyDays &&
      !needsEnsure;

    rangeFetchInFlightRef.current = true;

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

    const applyResult = (next: DashboardDataState) => {
      startTransition(() => {
        if (cancelled) return;
        lastFetchedWindowKeyRef.current = windowKey;
        rangeFetchInFlightRef.current = false;
        dataRef.current = next.data;
        completedViewRef.current = { windowKey, state: next };
        setState(next);
      });
    };

    const run = async () => {
      try {
        if (needsEnsure) {
          await ensureLocalRange(lookbackDays, { expandStatsSince: isPreset });
          if (cancelled) return;
          ensuredMaxDaysRef.current = Math.max(
            ensuredMaxDaysRef.current,
            lookbackDays,
          );
          datasetCacheRef.current = null;
          cachedDailyDaysRef.current = 0;
          cachedHourlyDaysRef.current = 0;
          lastFingerprintRef.current = null;
        }

        const canReuseDaily =
          datasetCacheRef.current != null &&
          cachedDailyDaysRef.current >= fetchDays.dailyDays &&
          !needsEnsure &&
          (isRangeDrivenRefresh || isHourlyExpansion);

        const dataset = canReuseDaily
          ? await fetchUsageDatasetThin(
              datasetCacheRef.current!,
              fetchDays.breakdownDays,
              fetchDays.hourlyDays,
              toDate,
            )
          : await fetchUsageDataset({
              ...fetchDays,
              ...(toDate ? { toDate } : {}),
            });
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
              lastFetchedWindowKeyRef.current = windowKey;
              rangeFetchInFlightRef.current = false;
              const next: DashboardDataState = {
                data: prior,
                source: 'api',
                loading: false,
                refreshing: false,
                syncingRange: false,
                error: null,
              };
              completedViewRef.current = { windowKey, state: next };
              setState((current) => {
                if (
                  !current.loading &&
                  !current.refreshing &&
                  !current.syncingRange &&
                  current.data === prior &&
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
            data: buildDashboardDataFromDataset(dataset, liveWindow),
            source: 'api',
            loading: false,
            refreshing: false,
            syncingRange: false,
            error: null,
          });
          return;
        }

        const emptyMessage = '当前时间范围暂无用量记录';
        lastFingerprintRef.current = `empty|${windowKey}`;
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
  }, [
    liveWindow,
    windowKey,
    lookbackDays,
    rangeDays,
    isPreset,
    toDate,
    selectedDate,
    revision,
    mockEnabled,
    cliBackend,
    authStatus,
  ]);

  useEffect(() => {
    if (!isCliBackend()) return;

    const poll = () => {
      if (document.visibilityState === 'hidden') return;
      if (rangeFetchInFlightRef.current) return;
      reload();
    };
    const timer = window.setInterval(poll, POLL_MS);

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
  }, [reload]);

  return {
    ...state,
    reload,
    /** Window actually used for the rendered data (calendar-anchored for presets). */
    rangeWindow: activeRangeWindow,
  };
}
