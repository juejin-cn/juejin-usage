import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DASHBOARD_RANGE_DAYS,
  type DashboardRange,
} from './DashboardFilter';
import { UsageReceipt } from './UsageReceipt';
import { JuejinAuthProvider } from '@/hooks/JuejinAuthContext';
import {
  ShareSnapshotProvider,
  useShareSnapshot,
} from '@/hooks/ShareSnapshotContext';
import { useDashboardData } from '@/hooks/useDashboardData';
import { fetchConfig } from '@/lib/api';
import { localDateNow } from '@/lib/stats-timezone';
import { getTauriDesktopBridge } from '@/lib/tauri-desktop';
import { sourceLabel } from '@/lib/tokens';
import { filterTrendRowsBySources, summarizeTrendRows } from '@/lib/usage-filter';
import './NotchReceiptView.css';

const RANGE_LABELS: Record<DashboardRange, string> = {
  today: '今天',
  'last-7-days': '近 7 天',
  'last-30-days': '近 30 天',
  'last-90-days': '近 90 天',
  all: '全部时间',
};

function isDashboardRange(value: unknown): value is DashboardRange {
  return typeof value === 'string' && value in DASHBOARD_RANGE_DAYS;
}

/** Dedicated transparent notch-anchored receipt printer window. */
export function NotchReceiptView() {
  const [userId, setUserId] = useState<string | null>(null);
  const [userName, setUserName] = useState('');
  const [avatarLarge, setAvatarLarge] = useState('');

  useEffect(() => {
    let alive = true;
    void fetchConfig()
      .then((config) => {
        if (!alive) return;
        setUserId(config.juejin.userId ?? null);
        setUserName(config.juejin.userName ?? '');
        setAvatarLarge(config.juejin.avatarLarge ?? '');
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  return (
    <JuejinAuthProvider
      authStatus={userId ? 'authenticated' : 'unauthenticated'}
      avatarLarge={avatarLarge}
      userId={userId}
      userName={userName}
    >
      <ShareSnapshotProvider>
        <NotchReceiptContent />
      </ShareSnapshotProvider>
    </JuejinAuthProvider>
  );
}

function NotchReceiptContent() {
  const bridge = getTauriDesktopBridge();
  const [range, setRange] = useState<DashboardRange>('last-7-days');
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [replayToken, setReplayToken] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const lastHeightRef = useRef(0);
  const { publishSnapshot, snapshot } = useShareSnapshot();

  const lastSeqRef = useRef(0);

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    const applyPayload = (payload: { range?: string; tools?: string[]; openSeq?: number }) => {
      if (!alive) return;
      if (isDashboardRange(payload.range)) setRange(payload.range);
      if (Array.isArray(payload.tools)) setSelectedTools(payload.tools);
      const seq = payload.openSeq ?? 0;
      if (seq > 0 && seq !== lastSeqRef.current) {
        lastSeqRef.current = seq;
        setReplayToken(seq);
      } else if (seq === 0) {
        setReplayToken((n) => n + 1);
      }
    };
    void bridge.getNotchReceiptState?.().then(applyPayload).catch(() => {});
    const stop = bridge.onNotchReceiptOpen?.(applyPayload);
    return () => {
      alive = false;
      stop?.();
    };
  }, [bridge]);

  const rangeDays = DASHBOARD_RANGE_DAYS[range];
  const { data, loading } = useDashboardData(rangeDays);

  const isHourly = rangeDays === 1;

  const visibleToolRows = useMemo(() => {
    if (selectedTools.length === 0) return data.toolModelUsage;
    const selected = new Set(selectedTools);
    return data.toolModelUsage.filter((row) => selected.has(row.source));
  }, [data.toolModelUsage, selectedTools]);

  const visibleTrendRows = useMemo(
    () =>
      filterTrendRowsBySources({
        dailyRows: data.rangeDailyUsage,
        hourlyRows: data.todayHourlyUsage,
        hourlyApiRows: data.hourlyApiRows,
        hourlyDate: isHourly ? localDateNow() : undefined,
        heatmapDays: data.heatmapDays,
        modelRows: data.modelRows,
        toolRows: data.toolModelUsage,
        selectedSources: selectedTools,
      }),
    [
      data.heatmapDays,
      data.hourlyApiRows,
      data.modelRows,
      data.rangeDailyUsage,
      data.todayHourlyUsage,
      data.toolModelUsage,
      isHourly,
      selectedTools,
    ],
  );

  const visibleSummary = useMemo(
    () =>
      summarizeTrendRows({
        dailyRows: visibleTrendRows.dailyRows,
        hourlyRows: visibleTrendRows.hourlyRows,
        hourly: isHourly,
      }),
    [isHourly, visibleTrendRows],
  );

  useEffect(() => {
    if (loading) return;
    publishSnapshot({
      rangeLabel: RANGE_LABELS[range],
      summary: visibleSummary,
      toolLabel:
        selectedTools.length > 0
          ? selectedTools.map(sourceLabel).join('、')
          : '全部工具',
      tools: visibleToolRows
        .filter((row) => row.tokens > 0 || row.costUsd > 0)
        .map((row) => ({
          source: row.source,
          label: sourceLabel(row.source),
          tokens: row.tokens,
          costUsd: row.costUsd,
        })),
    });
  }, [loading, publishSnapshot, range, selectedTools, visibleSummary, visibleToolRows]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || !snapshot || !bridge?.resizeNotchReceipt) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        const receiptSvg = el.querySelector<SVGSVGElement>('svg[role="img"]');
        const intrinsicHeight = Number(receiptSvg?.getAttribute('height') ?? 0);
        const svgHeight =
          intrinsicHeight > 0
            ? intrinsicHeight
            : receiptSvg
              ? Math.ceil(receiptSvg.getBoundingClientRect().height)
              : 0;
        if (svgHeight <= 0) return;
        // Printer housing (~75px) + receipt SVG + floating action pill (~56px) + shadow margin
        const desired = Math.max(360, svgHeight + 148);
        if (Math.abs(desired - lastHeightRef.current) < 4) return;
        lastHeightRef.current = desired;
        void bridge.resizeNotchReceipt?.(desired).catch(() => {});
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [bridge, snapshot]);

  const handleClose = () => {
    void bridge?.closeNotchReceipt?.().catch(() => {});
  };

  return (
    <div
      ref={rootRef}
      className="notch-receipt-root font-sans text-foreground"
      onClick={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <UsageReceipt
        mode="notch"
        onClose={handleClose}
        replayToken={replayToken}
      />
    </div>
  );
}
