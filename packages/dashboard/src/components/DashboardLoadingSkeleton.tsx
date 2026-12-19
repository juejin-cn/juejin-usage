import { LoaderCircle } from 'lucide-react';
import { Card } from '@/components/UsageCard';
import type { BootStatusText } from '@/lib/boot-status';

const placeholder = 'rounded bg-surface-secondary';

/** Compact chart-card placeholder used while loading or switching ranges. */
export function DashboardChartSlotSkeleton() {
  return (
    <Card aria-hidden="true" className="min-w-0 overflow-hidden rounded-2xl">
      <Card.Header className="flex-row items-start justify-between gap-3 pb-0">
        <div className="space-y-2">
          <div className={`${placeholder} h-5 w-28`} />
          <div className={`${placeholder} h-3.5 w-44`} />
        </div>
        <div className={`${placeholder} h-6 w-20 rounded-lg`} />
      </Card.Header>
      <Card.Content className="pt-4">
        <div className={`${placeholder} h-56 w-full rounded-xl`} />
      </Card.Content>
    </Card>
  );
}

function DashboardProjectSlotSkeleton() {
  return (
    <Card
      aria-hidden="true"
      className="min-w-0 overflow-hidden rounded-2xl md:col-span-2"
    >
      <Card.Header className="flex-row items-center justify-between gap-3 pb-0">
        <div className={`${placeholder} h-5 w-24`} />
      </Card.Header>
      <Card.Content className="pt-2">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-3">
          {Array.from({ length: 6 }, (_, index) => (
            <div
              key={index}
              className="flex items-center gap-3 rounded-xl bg-surface-secondary/50 px-3 py-2.5"
            >
              <div className={`${placeholder} size-10 shrink-0 rounded-lg`} />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className={`${placeholder} h-4 w-3/4`} />
                <div className={`${placeholder} h-3 w-1/2`} />
                <div className={`${placeholder} h-1 w-full rounded-full`} />
              </div>
            </div>
          ))}
        </div>
      </Card.Content>
    </Card>
  );
}

function DashboardDistributionSlotSkeleton() {
  return (
    <Card
      aria-hidden="true"
      className="min-w-0 gap-3.5 overflow-hidden rounded-2xl"
    >
      <Card.Header className="flex-row items-start justify-between gap-3 pb-0">
        <div className="space-y-2">
          <div className={`${placeholder} h-5 w-24`} />
          <div className={`${placeholder} h-3.5 w-44`} />
        </div>
        <div className={`${placeholder} h-6 w-20 rounded-lg`} />
      </Card.Header>
      <Card.Content className="pt-0">
        <div className={`${placeholder} mt-0 mb-3.5 h-2.5 w-full rounded-full`} />
        <div className="space-y-2.5">
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="flex items-center justify-between gap-3">
              <div className={`${placeholder} h-4 w-32`} />
              <div className={`${placeholder} h-4 w-24`} />
            </div>
          ))}
        </div>
      </Card.Content>
    </Card>
  );
}

/** Overview (metrics + heatmap) placeholder matching Web's clean pulse skeleton. */
export function DashboardOverviewSlotSkeleton() {
  return (
    <div aria-hidden="true" className="w-full">
      <section className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Card
            className="min-h-[5.5rem] min-w-0 overflow-hidden rounded-2xl px-3.5 py-2.5"
            key={index}
          >
            <Card.Content className="flex h-full flex-col gap-1.5 p-0">
              <div className="flex h-5 items-center justify-between gap-2">
                <div className={`${placeholder} h-3.5 w-16`} />
                <div className={`${placeholder} h-5 w-14 rounded-full`} />
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_4.5rem] items-end gap-2">
                <div className="flex flex-col gap-1">
                  <div className={`${placeholder} h-6 w-24`} />
                  <div className={`${placeholder} h-3.5 w-20`} />
                </div>
                <div className={`${placeholder} h-7 w-[4.5rem] justify-self-end`} />
              </div>
            </Card.Content>
          </Card>
        ))}
      </section>
      <Card className="@container mt-4 rounded-2xl p-4 sm:p-5">
        <div className="usage-heatmap-placeholder" />
      </Card>
    </div>
  );
}

/**
 * Layout-stable pulse skeleton matching Web's smooth loading transition.
 * When `status` is provided, a caption above the skeleton narrates the
 * current startup / scan phase (and channel) instead of an unexplained wait.
 */
export function DashboardLoadingSkeleton({
  status,
}: {
  status?: BootStatusText | null;
} = {}) {
  return (
    <div aria-busy="true" className="w-full">
      <div
        aria-label="用量数据加载中"
        aria-live="polite"
        className="mb-3 flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted"
        data-boot-phase={status?.phase ?? 'loading'}
        role="status"
      >
        <LoaderCircle
          aria-hidden="true"
          className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
        />
        <span className="text-foreground/75">
          {status?.title ?? '正在加载用量数据…'}
        </span>
        {status?.detail && (
          <span className="text-xs text-muted">{status.detail}</span>
        )}
      </div>
      <div
        aria-hidden="true"
        className="w-full motion-safe:animate-pulse"
      >
        <DashboardOverviewSlotSkeleton />

        <section className="mt-4 grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
          <DashboardChartSlotSkeleton />
          <DashboardChartSlotSkeleton />
          <DashboardProjectSlotSkeleton />
          <DashboardDistributionSlotSkeleton />
          <DashboardDistributionSlotSkeleton />
        </section>
      </div>
    </div>
  );
}
