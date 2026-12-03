import { useMemo, useState } from 'react';
import {
  addLocalDays,
  localDateNow,
} from '@/lib/stats-timezone';
import {
  type DashboardDateRange,
  clampDateRange,
  daysInRange,
  formatDateRangeLabel,
} from '@/lib/dashboard-range';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] as const;
const MONTH_NAMES = [
  '1月',
  '2月',
  '3月',
  '4月',
  '5月',
  '6月',
  '7月',
  '8月',
  '9月',
  '10月',
  '11月',
  '12月',
] as const;

function addMonths(month: string, delta: number): string {
  const [year, monthNumber] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year ?? 1970, (monthNumber ?? 1) - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}

function monthLabel(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number);
  return `${year}年${MONTH_NAMES[(monthNumber ?? 1) - 1] ?? ''}`;
}

function daysInMonth(month: string): number {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year ?? 1970, monthNumber ?? 1, 0)).getUTCDate();
}

/** Monday-first weekday index (0..6). */
function weekdayIndex(date: string): number {
  return (new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7;
}

function buildMonthCells(month: string): Array<string | null> {
  const first = `${month}-01`;
  const leading = weekdayIndex(first);
  const count = daysInMonth(month);
  const cells: Array<string | null> = Array.from({ length: leading }, () => null);
  for (let day = 1; day <= count; day++) {
    cells.push(`${month}-${String(day).padStart(2, '0')}`);
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

function isInRange(
  date: string,
  start: string | null,
  end: string | null,
): boolean {
  if (!start || !end) return false;
  return date > start && date < end;
}

export interface DashboardDateRangePickerProps {
  initialRange?: DashboardDateRange | null;
  minDate?: string;
  /** Defaults to today in the stats timezone. */
  maxDate?: string;
  onApply: (range: DashboardDateRange) => void;
  onCancel?: () => void;
  className?: string;
}

/**
 * Two-month, Monday-first calendar for an inclusive custom range.
 * Presentational only: callers own the popover/modal shell.
 */
export function DashboardDateRangePicker({
  initialRange = null,
  minDate = '1970-01-01',
  maxDate,
  onApply,
  onCancel,
  className = '',
}: DashboardDateRangePickerProps) {
  const today = localDateNow();
  const upperBound = maxDate && maxDate < today ? maxDate : today;
  const initial = initialRange
    ? clampDateRange(initialRange, { minDate, maxDate: upperBound })
    : null;

  const [start, setStart] = useState<string | null>(initial?.from ?? null);
  const [end, setEnd] = useState<string | null>(initial?.to ?? null);
  const [hover, setHover] = useState<string | null>(null);
  const [visibleMonth, setVisibleMonth] = useState(() =>
    (initial?.from ?? addLocalDays(upperBound, -29)).slice(0, 7),
  );

  const months = useMemo(
    () => [visibleMonth, addMonths(visibleMonth, 1)],
    [visibleMonth],
  );
  const rangeDays =
    start && end ? daysInRange(start, end) : start ? 1 : 0;
  const selectionLabel =
    start && end
      ? `${formatDateRangeLabel({ from: start, to: end })} · 共 ${rangeDays} 天`
      : start
        ? `${formatDateRangeLabel({ from: start, to: start })} · 请选择结束日期`
        : '请选择开始日期和结束日期';

  const canGoPrev = minDate.slice(0, 7) < visibleMonth;
  const canGoNext = addMonths(visibleMonth, 1) < upperBound.slice(0, 7);

  const choose = (date: string) => {
    if (!start || (start && end)) {
      setStart(date);
      setEnd(null);
      setHover(null);
      return;
    }
    if (date < start) {
      setEnd(start);
      setStart(date);
    } else {
      setEnd(date);
    }
  };

  const previewEnd = end ?? (start && hover && hover >= start ? hover : null);

  return (
    <div className={`w-full select-none ${className}`}>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {months.map((month, monthIndex) => {
          const cells = buildMonthCells(month);
          return (
            <div key={month} className="min-w-0">
              <div className="mb-2 flex h-8 items-center justify-between">
                {monthIndex === 0 ? (
                  <button
                    type="button"
                    aria-label="上个月"
                    disabled={!canGoPrev}
                    onClick={() => setVisibleMonth(addMonths(visibleMonth, -1))}
                    className="grid size-8 place-items-center rounded-md text-muted transition-colors hover:bg-surface-secondary hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent"
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M10 3 5 8l5 5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                ) : <span className="size-8" />}
                <span className="text-sm font-medium tabular-nums">
                  {monthLabel(month)}
                </span>
                {monthIndex === months.length - 1 ? (
                  <button
                    type="button"
                    aria-label="下个月"
                    disabled={!canGoNext}
                    onClick={() => setVisibleMonth(addMonths(visibleMonth, 1))}
                    className="grid size-8 place-items-center rounded-md text-muted transition-colors hover:bg-surface-secondary hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent"
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="m6 3 5 5-5 5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                ) : <span className="size-8" />}
              </div>

              <div
                className="grid grid-cols-7 text-center"
                onMouseLeave={() => setHover(null)}
              >
                {WEEKDAYS.map((label) => (
                  <span key={label} className="grid h-8 place-items-center text-xs text-muted">
                    {label}
                  </span>
                ))}
                {cells.map((date, index) => {
                  if (!date) return <span key={`empty-${index}`} className="h-9" />;
                  const disabled = date < minDate || date > upperBound;
                  const selected = date === start || date === end;
                  const inRange = isInRange(date, start, previewEnd);
                  const isToday = date === today;
                  return (
                    <button
                      key={date}
                      type="button"
                      disabled={disabled}
                      aria-pressed={selected}
                      aria-label={formatDateRangeLabel({ from: date, to: date })}
                      onClick={() => choose(date)}
                      onMouseEnter={() => !disabled && setHover(date)}
                      onFocus={() => !disabled && setHover(date)}
                      className={[
                        'relative mx-auto grid size-9 place-items-center rounded-lg text-sm tabular-nums transition-colors',
                        disabled
                          ? 'cursor-not-allowed text-muted/40'
                          : 'cursor-pointer text-foreground hover:bg-surface-secondary',
                        inRange ? 'bg-accent/10 text-foreground hover:bg-accent/20' : '',
                        selected
                          ? 'bg-accent font-semibold text-white hover:bg-accent hover:text-white'
                          : '',
                        isToday && !selected ? 'font-semibold text-accent' : '',
                      ].join(' ')}
                    >
                      {Number(date.slice(8, 10))}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-4 flex flex-col gap-3 border-t border-black/6 pt-3 dark:border-white/10 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 truncate text-xs text-muted" aria-live="polite">
          {selectionLabel}
        </p>
        <div className="flex shrink-0 justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 rounded-lg bg-surface-secondary px-3 text-xs font-medium text-foreground transition-colors hover:brightness-95"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!start || !end}
            onClick={() => {
              if (!start || !end) return;
              onApply({ from: start, to: end });
            }}
            className="h-8 rounded-lg bg-accent px-3 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            应用
          </button>
        </div>
      </div>
    </div>
  );
}
