import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleQuestion, Xmark } from '@gravity-ui/icons';
import { Button, Card, Chip, Modal, Switch, Tooltip } from '@heroui/react';
import { CHART_TOOLTIP_SURFACE_CLASSNAME } from '@/components/ChartPrimitives';
import { ProviderIcon } from '@/components/ProviderIcon';
import {
  CompositionBar,
  CompositionTable,
  OTHER_COMPOSITION_COLOR,
  type CompositionTableRow,
} from '@/components/UsageComposition';
import type { DashboardProjectUsageRow } from '@/lib/dashboard-mock-data';
import {
  buildProjectModelStackedChart,
  type ProjectModelChartSeries,
  type ProjectModelStackedChartRow,
} from '@/lib/chart-data';
import { CostAmount } from '@/components/CostAmount';
import { formatPct, formatTokens, formatTokensExact } from '@/lib/format';
import { formatCost } from '@/lib/currency';
import { useCurrency } from '@/hooks/useCurrency';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { sourceLabel } from '@/lib/tokens';
import { cn } from '@/lib/utils';

const MAX_VISIBLE_PROJECT_FOLDERS = 6;
const MAX_TOOLTIP_MODELS = 6;
const PROJECT_HELP =
  '按工作目录查看用量。仅本地展示，不上报。部分工具如 Cursor 暂无项目信息。';
const HIDE_PROJECT_NAMES_KEY = 'tud.projectHideNames';

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function getDisplayProjectLabel(
  row: { project: string; label: string },
  index: number,
  hideNames: boolean,
): string {
  if (!hideNames) return row.label;
  if (row.project === 'unknown' || row.label === '未知项目') return row.label;
  return `项目 ${index + 1}`;
}

function percentage(part: number, total: number) {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1_000) / 10;
}

function isUnknownProject(row: DashboardProjectUsageRow): boolean {
  return row.project === 'unknown' || row.label === '未知项目';
}

export function ProjectUsagePanel({
  rows,
  className,
  selectedProject = null,
  onSelectProject,
}: {
  rows: DashboardProjectUsageRow[];
  className?: string;
  selectedProject?: string | null;
  onSelectProject?: (project: string | null) => void;
}) {
  useCurrency();
  const headingId = useId();
  const modalPortalRef = useRef<HTMLDivElement>(null);
  const [isAllOpen, setIsAllOpen] = useState(false);
  const [showUnknown, setShowUnknown] = useState(false);
  const [hideNames, setHideNames] = useLocalStorage<boolean>(
    HIDE_PROJECT_NAMES_KEY,
    false,
    isBoolean,
  );
  const hasUnknown = useMemo(() => rows.some(isUnknownProject), [rows]);

  const filteredRows = useMemo(
    () => (showUnknown ? rows : rows.filter((row) => !isUnknownProject(row))),
    [rows, showUnknown],
  );

  const viewTotalTokens = useMemo(
    () => filteredRows.reduce((sum, row) => sum + row.tokens, 0),
    [filteredRows],
  );

  const viewRows = useMemo(
    () =>
      filteredRows.map((row) => ({
        ...row,
        pct: percentage(row.tokens, viewTotalTokens),
      })),
    [filteredRows, viewTotalTokens],
  );

  const chart = useMemo(
    () => buildProjectModelStackedChart(viewRows),
    [viewRows],
  );
  const hasMoreRows = chart.rows.length > MAX_VISIBLE_PROJECT_FOLDERS;
  const visibleRows = hasMoreRows
    ? chart.rows.slice(0, MAX_VISIBLE_PROJECT_FOLDERS)
    : chart.rows;

  const selectedProjectLabel = useMemo(() => {
    if (!selectedProject) return null;
    const index = viewRows.findIndex((row) => row.project === selectedProject);
    if (index < 0) return null;
    return getDisplayProjectLabel(viewRows[index]!, index, hideNames);
  }, [hideNames, selectedProject, viewRows]);

  return (
    <Card className={cn('min-w-0 gap-2 overflow-hidden rounded-2xl', className)}>
      <Card.Header className="flex-row flex-nowrap items-center justify-between gap-3 pb-0">
        <div className="min-w-0 flex-1">
          <Card.Title className="flex items-center gap-1.5" id={headingId}>
            <span>项目分布</span>
            <ProjectHelpTooltip />
          </Card.Title>
        </div>
        <div className="flex min-w-0 shrink-0 items-center gap-3">
          {selectedProjectLabel ? (
            <Chip className="max-w-44 gap-1.5" size="sm" variant="soft">
              <Chip.Label className="truncate">
                当前项目：{selectedProjectLabel}
              </Chip.Label>
              <Button
                aria-label="清除项目筛选"
                className="h-5 min-w-0 gap-0 px-1"
                size="sm"
                variant="ghost"
                onPress={() => onSelectProject?.(null)}
              >
                <Xmark className="size-3.5" />
              </Button>
            </Chip>
          ) : null}
          {hasUnknown ? (
            <Switch
              className="shrink-0"
              isSelected={showUnknown}
              size="sm"
              onChange={setShowUnknown}
            >
              <Switch.Content className="gap-1.5 text-xs font-normal text-muted">
                <Switch.Control className="ring-1 ring-inset ring-border/70">
                  <Switch.Thumb />
                </Switch.Control>
                未知项目
              </Switch.Content>
            </Switch>
          ) : null}
          <Switch
            className="shrink-0"
            isSelected={hideNames}
            size="sm"
            onChange={setHideNames}
          >
            <Switch.Content className="gap-1.5 text-xs font-normal text-muted">
              <Switch.Control className="ring-1 ring-inset ring-border/70">
                <Switch.Thumb />
              </Switch.Control>
              隐藏项目名
            </Switch.Content>
          </Switch>
        </div>
      </Card.Header>

      <Card.Content className="pt-0">
        {rows.length === 0 ? (
          <p className="flex min-h-40 items-center justify-center px-4 text-center text-sm text-muted">
            暂无项目用量
          </p>
        ) : filteredRows.length === 0 || chart.rows.length === 0 ? (
          <p className="mt-4 flex min-h-36 items-center justify-center px-4 text-center text-sm text-muted">
            {hasUnknown && !showUnknown
              ? '当前仅有未知项目，可开启「未知项目」查看'
              : '当前范围暂无项目用量'}
          </p>
        ) : (
          <div aria-labelledby={headingId} className="min-w-0" role="region">
            <ProjectFolderGrid
              disableHover={isAllOpen}
              hideNames={hideNames}
              rows={visibleRows}
              selectedProject={selectedProject}
              series={chart.series}
              onSelectProject={onSelectProject}
            />
            {hasMoreRows ? (
              <Button
                className="mt-2.5 w-full"
                size="sm"
                variant="ghost"
                onPress={() => setIsAllOpen(true)}
              >
                查看全部（{chart.rows.length}）
              </Button>
            ) : null}
            <AccessibleProjectDetails
              hideNames={hideNames}
              rows={chart.rows}
              series={chart.series}
            />
          </div>
        )}
      </Card.Content>

      <Modal isOpen={isAllOpen} onOpenChange={setIsAllOpen}>
        <Modal.Backdrop>
          <Modal.Container className="max-w-4xl">
            <div ref={modalPortalRef} className="relative">
              <Modal.Dialog className="w-[min(56rem,calc(100vw-2rem))] max-w-4xl overflow-hidden p-0">
                <Modal.CloseTrigger aria-label="关闭" />
                <Modal.Header className="px-6 pt-5 pb-3">
                  <Modal.Heading>项目分布</Modal.Heading>
                </Modal.Header>
                <Modal.Body className="max-h-[68vh] overflow-y-auto px-6 pt-1 pb-6">
                  <ProjectFolderGrid
                    compact
                    hideNames={hideNames}
                    portalContainerRef={modalPortalRef}
                    rows={chart.rows}
                    selectedProject={selectedProject}
                    series={chart.series}
                    onSelectProject={onSelectProject}
                  />
                </Modal.Body>
              </Modal.Dialog>
            </div>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal>
    </Card>
  );
}

interface HoveredFolder {
  row: ProjectModelStackedChartRow;
  displayLabel: string;
  x: number;
  y: number;
}

function ProjectFolderGrid({
  rows,
  series,
  compact = false,
  disableHover = false,
  hideNames = false,
  selectedProject = null,
  onSelectProject,
  portalContainerRef,
}: {
  rows: ProjectModelStackedChartRow[];
  series: ProjectModelChartSeries[];
  compact?: boolean;
  disableHover?: boolean;
  hideNames?: boolean;
  selectedProject?: string | null;
  onSelectProject?: (project: string | null) => void;
  portalContainerRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const [hovered, setHovered] = useState<HoveredFolder | null>(null);
  const selectable = typeof onSelectProject === 'function';

  useEffect(() => {
    if (disableHover) setHovered(null);
  }, [disableHover]);

  useEffect(() => {
    if (!hovered) return;
    const clear = () => setHovered(null);
    window.addEventListener('scroll', clear, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', clear, { capture: true });
  }, [hovered]);

  const toggleProject = (project: string) => {
    if (!onSelectProject) return;
    onSelectProject(selectedProject === project ? null : project);
  };

  return (
    <>
      <div
        className={cn(
          'grid min-w-0 gap-2',
          compact
            ? 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3'
            : 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3',
        )}
      >
        {rows.map((row, index) => {
          const displayLabel = getDisplayProjectLabel(row, index, hideNames);
          const isSelected = selectedProject === row.project;
          const activeSegments = series.flatMap((item) => {
            const segment = row.segments[item.key];
            if (!segment || segment.tokens <= 0) return [];
            return [{ item, segment }];
          });

          return (
            <div
              key={row.project}
              aria-pressed={selectable ? isSelected : undefined}
              className={cn(
                'group relative flex min-w-0 cursor-pointer items-center gap-2.5 rounded-xl border bg-surface-secondary/50 px-2.5 py-2 text-left transition-colors hover:bg-surface-secondary',
                isSelected
                  ? 'border-accent ring-1 ring-accent/30'
                  : 'border-transparent hover:border-border/70',
              )}
              role={selectable ? 'button' : undefined}
              tabIndex={selectable ? 0 : undefined}
              onClick={() => toggleProject(row.project)}
              onKeyDown={(event) => {
                if (!selectable) return;
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  toggleProject(row.project);
                }
              }}
              onMouseEnter={(event) => {
                if (disableHover) return;
                const rect = event.currentTarget.getBoundingClientRect();
                setHovered({
                  row,
                  displayLabel,
                  x: rect.left + rect.width / 2,
                  y: rect.top,
                });
              }}
              onMouseLeave={() => setHovered(null)}
            >
              <FolderMark className="size-9 shrink-0 transition-transform duration-200 group-hover:scale-105" />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <p
                    className="min-w-0 truncate text-sm font-medium text-foreground"
                    title={hideNames ? undefined : displayLabel}
                  >
                    {displayLabel}
                  </p>
                  <span className="shrink-0 text-xs font-medium text-foreground tabular-nums">
                    {formatPct(row.pct)}
                  </span>
                </div>
                <p
                  className="mt-0.5 text-xs text-muted tabular-nums"
                  title={`${formatTokens(row.tokens)} · ${formatCost(row.costUsd)} · ${row.modelCount} 模型`}
                >
                  <span className="flex min-w-0 flex-wrap items-baseline gap-x-1">
                    <span>{formatTokens(row.tokens)}</span>
                    <span aria-hidden="true">·</span>
                    <CostAmount align="start" usd={row.costUsd} />
                    <span aria-hidden="true">·</span>
                    <span>{row.modelCount} 模型</span>
                  </span>
                </p>
                <div
                  aria-hidden="true"
                  className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-surface-tertiary"
                >
                  <div className="composition-bar flex h-full">
                    {activeSegments.map(({ item, segment }) => (
                      <span
                        key={item.key}
                        className="min-w-[3px] border-surface not-first:border-l"
                        style={{
                          width: `${row.tokens > 0 ? (segment.tokens / row.tokens) * 100 : 0}%`,
                          backgroundColor: item.color,
                          opacity: item.isUnattributed ? 0.55 : 1,
                        }}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {hovered && !disableHover && typeof document !== 'undefined' && (
        <ProjectFolderTooltip
          hideNames={hideNames}
          hovered={hovered}
          portalTarget={portalContainerRef?.current ?? document.body}
          series={series}
        />
      )}
    </>
  );
}

function ProjectFolderTooltip({
  hideNames,
  hovered,
  portalTarget,
  series,
}: {
  hideNames: boolean;
  hovered: HoveredFolder;
  portalTarget: Element;
  series: ProjectModelChartSeries[];
}) {
  const { row, displayLabel, x, y } = hovered;
  const halfWidth = 208;
  const clampedX = Math.max(
    halfWidth,
    Math.min(
      x,
      (typeof window !== 'undefined' ? window.innerWidth : 1200) - halfWidth,
    ),
  );
  const flipBelow = y < 320;

  const allEntries = series
    .flatMap((item) => {
      const segment = row.segments[item.key];
      if (!segment || segment.tokens <= 0) return [];
      return [{ item, segment }];
    })
    .sort((a, b) => b.segment.tokens - a.segment.tokens);

  const tableRows: CompositionTableRow[] = [];
  const collapseTail = allEntries.length > MAX_TOOLTIP_MODELS;
  const direct = collapseTail
    ? allEntries.slice(0, MAX_TOOLTIP_MODELS - 1)
    : allEntries;
  const tail = collapseTail ? allEntries.slice(MAX_TOOLTIP_MODELS - 1) : [];

  for (const { item, segment } of direct) {
    tableRows.push({
      key: item.key,
      label: segment.model,
      title: segment.source
        ? `${sourceLabel(segment.source)} · ${segment.model}`
        : segment.model,
      count: segment.tokens,
      color: item.color,
      icon: segment.source ? (
        <ProviderIcon className="shrink-0" provider={segment.source} size={16} />
      ) : undefined,
    });
  }

  if (tail.length > 0) {
    const tailTokens = tail.reduce((sum, entry) => sum + entry.segment.tokens, 0);
    tableRows.push({
      key: '__other__',
      label: `其他 (${tail.length})`,
      count: tailTokens,
      color: OTHER_COMPOSITION_COLOR,
    });
  }

  return createPortal(
    <div
      aria-live="polite"
      className="usage-heatmap-tooltip pointer-events-none fixed z-9999 w-[26rem] max-w-[calc(100vw-32px)]"
      data-side={flipBelow ? 'bottom' : 'top'}
      role="status"
      style={{
        left: clampedX,
        top: flipBelow ? y + 72 : y,
        transform: flipBelow
          ? 'translate(-50%, 10px)'
          : 'translate(-50%, calc(-100% - 10px))',
      }}
    >
      <div className={cn('p-3.5 text-left', CHART_TOOLTIP_SURFACE_CLASSNAME)}>
        <div className="flex items-center justify-between gap-2">
          <p
            className="truncate text-sm font-semibold text-foreground"
            title={hideNames ? undefined : displayLabel}
          >
            {displayLabel}
          </p>
          <span className="shrink-0 text-xs text-muted tabular-nums">
            占比 {formatPct(row.pct)}
          </span>
        </div>

        <p className="mt-2 flex flex-wrap items-start gap-x-2">
          <strong
            className="font-[family-name:var(--font-dashboard-din)] text-2xl/7 font-bold tabular-nums text-foreground"
            title={formatTokensExact(row.tokens)}
          >
            {formatTokens(row.tokens)}
          </strong>
          <span className="text-sm text-muted">总 Token</span>
          <CostAmount
            className="ml-auto font-[family-name:var(--font-dashboard-din)] text-sm font-semibold text-muted"
            usd={row.costUsd}
          />
        </p>

        {tableRows.length > 0 && (
          <>
            <CompositionBar total={row.tokens} segments={tableRows} />
            <CompositionTable
              ariaLabel={`${displayLabel} 模型 Token 构成`}
              categoryLabel="模型"
              quantityLabel="Token"
              rows={tableRows}
              total={row.tokens}
              hasShares={row.tokens > 0}
              wrapLabels
            />
          </>
        )}
      </div>
    </div>,
    portalTarget,
  );
}

function FolderMark({ className }: { className?: string }) {
  return (
    <svg
      className={cn('ui-as-folder-card__mark', className)}
      viewBox="0 0 67 67"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M11.17 15.35v15.36h44.67v-6.98c0-3.86-3.13-6.98-6.98-6.98H33.5l-3.93-5.89a5.58 5.58 0 0 0-4.64-2.49h-6.78c-3.86 0-6.98 3.13-6.98 6.98Z"
        fill="#00A1FF"
      />
      <path
        d="M33.5 16.75l-3.93-5.89a5.58 5.58 0 0 0-4.64-2.49h-6.78c-3.86 0-6.98 3.13-6.98 6.98v15.36h44.67v-6.98c0-3.86-3.13-6.98-6.98-6.98H33.5Zm0 0h-9.77"
        stroke="#00A1FF"
        strokeWidth="4.19"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M6.59 42.38c-1.05-5.26-1.57-7.89-.08-9.67l.31-.34c1.66-1.66 4.59-1.66 10.45-1.66h32.46c5.86 0 8.79 0 10.45 1.66l.31.34c1.49 1.78.97 4.41-.08 9.67-1.51 7.56-2.26 11.34-5.1 13.66l-.6.46c-3.01 2.13-7.23 2.13-15.66 2.13h-11.1c-8.43 0-12.64 0-15.66-2.13l-.6-.46c-2.84-2.32-3.6-6.1-5.1-13.66Z"
        fill="#3CC7FF"
        stroke="#3CC7FF"
        strokeWidth="4.19"
      />
    </svg>
  );
}

function ProjectHelpTooltip() {
  return (
    <Tooltip closeDelay={80} delay={100}>
      <Button
        aria-label="查看项目分布说明"
        className="h-5 min-h-5 w-5 min-w-5 rounded-full p-0 text-muted"
        isIconOnly
        size="sm"
        variant="ghost"
      >
        <CircleQuestion className="h-3.5 w-3.5" />
      </Button>
      <Tooltip.Content className="max-w-64 p-3" placement="top" showArrow>
        <p className="text-xs leading-relaxed text-foreground">{PROJECT_HELP}</p>
      </Tooltip.Content>
    </Tooltip>
  );
}

function AccessibleProjectDetails({
  hideNames,
  rows,
  series,
}: {
  hideNames: boolean;
  rows: ProjectModelStackedChartRow[];
  series: ProjectModelChartSeries[];
}) {
  return (
    <div className="sr-only">
      <h4>项目与模型精确用量</h4>
      <ol>
        {rows.map((row, index) => (
          <li key={row.project}>
            {getDisplayProjectLabel(row, index, hideNames)}：{formatTokens(row.tokens)}，
            {formatCost(row.costUsd)}，占全部 Token {formatPct(row.pct)}，
            {row.modelCount} 个模型。
            <ul>
              {series.map((item) => {
                const segment = row.segments[item.key];
                if (!segment) return null;

                return (
                  <li key={item.key}>
                    {segment.source
                      ? `${sourceLabel(segment.source)} · ${segment.model}`
                      : segment.model}
                    ：{formatTokens(segment.tokens)}，
                    {formatCost(segment.costUsd)}，占当前项目 Token{' '}
                    {formatPct(segment.pct)}。
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ol>
    </div>
  );
}
