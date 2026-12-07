import { PanelHeaderPortal } from './PanelHeaderSlotContext';
import { PanelTabs } from './PanelTabs';
import { type ComponentType, startTransition, useMemo, useOptimistic, useState } from 'react';
import { Check, ChevronDown, Magnifier, Xmark } from '@gravity-ui/icons';
import {
  Button,
  ButtonGroup,
  Label,
  ListBox,
  Popover,
  Select,
  Tabs,
} from '@heroui/react';
import { FilterChromeActions } from '@/components/FilterChromeActions';
import { ProviderIcon } from '@/components/ProviderIcon';
import type { DashboardToolUsageRow } from '@/lib/dashboard-mock-data';
import { sourceLabel } from '@/lib/tokens';
import { cn } from '@/lib/utils';

export type DashboardRange =
  | 'today'
  | 'last-7-days'
  | 'last-30-days'
  | 'last-90-days'
  | 'all';

/**
 * Kept in sync with `MAX_LOCAL_RANGE_DAYS` in the core package. Importing the
 * core root here would pull Node-only modules into the browser bundle.
 */
export const ALL_RANGE_DAYS = 3650;

export const DASHBOARD_RANGE_DAYS: Record<DashboardRange, number> = {
  today: 1,
  'last-7-days': 7,
  'last-30-days': 30,
  'last-90-days': 90,
  // Local history has no 90-day ceiling; the server floors by localCollectSince.
  all: ALL_RANGE_DAYS,
};

export const RANGE_OPTIONS: readonly { id: DashboardRange; label: string }[] = [
  { id: 'today', label: '今天' },
  { id: 'last-7-days', label: '7D' },
  { id: 'last-30-days', label: '30D' },
  { id: 'last-90-days', label: '90D' },
  { id: 'all', label: '全部' },
];

const FILTER_CONTROL_HEIGHT = '!h-8 !min-h-8';

export interface DashboardRangeControlProps {
  value: DashboardRange;
  onChange: (value: DashboardRange) => void;
  disabled: boolean;
}

export function DashboardFilter({
  value,
  onChange,
  tools,
  selectedTools,
  onToolsChange,
  disabled = false,
  active = true,
  RangeControl = DefaultRangeControl,
}: {
  value: DashboardRange;
  onChange: (value: DashboardRange) => void;
  tools: DashboardToolUsageRow[];
  /** Empty = all available tools. */
  selectedTools: string[];
  onToolsChange: (sources: string[]) => void;
  /** When true, ignore range/tool changes (e.g. while local range sync runs). */
  disabled?: boolean;
  /** Whether the owning dashboard panel is currently visible in a keep-alive shell. */
  active?: boolean;
  RangeControl?: ComponentType<DashboardRangeControlProps>;
}) {
  // Commit the indicator first; the dashboard can render at transition priority.
  const [selectedRange, setSelectedRange] = useOptimistic(value);
  const handleRangeChange = (next: DashboardRange) => {
    if (disabled || next === selectedRange) return;
    startTransition(() => {
      setSelectedRange(next);
      onChange(next);
    });
  };

  const availableTools = useMemo(
    () => tools.filter((tool) => tool.tokens > 0),
    [tools],
  );

  const controls = (
    <>
      <RangeControl disabled={disabled} value={selectedRange} onChange={handleRangeChange} />

      {/* Always reserve the tools slot so Tabs don't shift when tools appear/vanish. */}
      <div className="flex min-h-8 min-w-0 shrink-0 items-center">
        {availableTools.length > 0 ? (
          <ToolChannelSelect
            selectedTools={selectedTools}
            tools={availableTools}
            onChange={(sources) => {
              if (disabled) return;
              onToolsChange(sources);
            }}
          />
        ) : null}
      </div>

      <div className="ml-auto shrink-0">
        <FilterChromeActions />
      </div>
    </>
  );

  return (
    <PanelHeaderPortal
      active={active}
      fallback={
        <div
          className="sticky top-0 z-30 -mx-4 mb-3 flex min-w-0 select-none flex-wrap items-center gap-2 bg-background px-4 py-2.5 [transform:translateZ(0)] sm:-mx-6 sm:px-6 md:-mx-12 md:px-12"
          aria-label="筛选条件"
        >
          <PanelTabs />
          {controls}
        </div>
      }
    >
      {controls}
    </PanelHeaderPortal>
  );
}

function DefaultRangeControl({ disabled, value, onChange }: DashboardRangeControlProps) {
  return (
    <>
      <div className="shrink-0 sm:hidden">
        <RangeSelect
          disabled={disabled}
          value={value}
          onChange={onChange}
        />
      </div>
      <Tabs
        className="hidden w-fit shrink-0 text-center sm:block"
        selectedKey={value}
        onSelectionChange={(key) => onChange(String(key) as DashboardRange)}
      >
        <Tabs.ListContainer>
          <Tabs.List
            aria-label="时间范围"
            className="w-fit *:h-6 *:w-fit *:px-3 *:text-sm *:font-normal *:data-[selected=true]:text-accent-foreground"
          >
            {RANGE_OPTIONS.map((option) => (
              <Tabs.Tab id={option.id} key={option.id}>
                <span className="text-xs font-normal">{option.label}</span>
                <Tabs.Indicator className="bg-accent" />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
      </Tabs>
    </>
  );
}

function RangeSelect({
  disabled,
  onChange,
  value,
}: {
  disabled: boolean;
  onChange: (value: DashboardRange) => void;
  value: DashboardRange;
}) {
  return (
    <Select
      aria-label="时间范围"
      className="min-w-0 max-w-[7.5rem] shrink text-xs"
      isDisabled={disabled}
      value={value}
      variant="secondary"
      onChange={(key) => {
        if (disabled || key == null) return;
        onChange(String(key) as DashboardRange);
      }}
    >
      <Label className="sr-only">时间范围</Label>
      <Select.Trigger
        className={`${FILTER_CONTROL_HEIGHT} !w-fit max-w-[7.5rem] items-center leading-none !rounded-full ps-4 pe-9 !text-xs font-normal`}
      >
        <Select.Value className="min-w-0 max-w-20 !text-xs" />
        <Select.Indicator className="size-3.5 text-muted" />
      </Select.Trigger>
      <Select.Popover className="w-50 rounded-xl bg-surface shadow-md" placement="bottom start">
        <ListBox aria-label="时间范围">
          {RANGE_OPTIONS.map((option) => (
            <ListBox.Item id={option.id} key={option.id} textValue={option.label}>
              {option.label}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}

/** The dashboard's single, compact searchable multi-select entry point for tools. */
export function ToolChannelSelect({
  tools,
  selectedTools,
  onChange,
}: {
  tools: DashboardToolUsageRow[];
  selectedTools: string[];
  onChange: (sources: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const availableSources = useMemo(
    () => new Set(tools.map((tool) => tool.source)),
    [tools],
  );
  const value = useMemo(
    () => selectedTools.filter((source) => availableSources.has(source)),
    [availableSources, selectedTools],
  );
  const selectedSet = useMemo(() => new Set(value), [value]);
  const hasSelection = value.length > 0;
  const singleSelectedTool =
    value.length === 1 ? tools.find((tool) => tool.source === value[0]) : undefined;

  const trimmedQuery = query.trim().toLowerCase();
  const filteredTools = useMemo(() => {
    if (!trimmedQuery) return tools;
    return tools.filter((tool) => {
      const label = sourceLabel(tool.source).toLowerCase();
      return label.includes(trimmedQuery) || tool.source.toLowerCase().includes(trimmedQuery);
    });
  }, [tools, trimmedQuery]);

  const toggleSource = (source: string) => {
    const next = new Set(value);
    if (next.has(source)) next.delete(source);
    else next.add(source);
    onChange([...next]);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) setQuery('');
  };

  return (
    <ButtonGroup className="shrink-0">
      <Popover isOpen={open} onOpenChange={handleOpenChange}>
        <Button
          aria-label="筛选工具"
          className={cn(
            `${FILTER_CONTROL_HEIGHT} !w-fit !min-w-0 max-w-52 items-center gap-1.5 !text-xs font-normal`,
            hasSelection ? '!rounded-l-full !rounded-r-none ps-3 pe-2.5' : '!rounded-full px-3',
          )}
          size="sm"
          variant="tertiary"
        >
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            {singleSelectedTool ? (
              <>
                <ProviderIcon provider={singleSelectedTool.source} size={15} />
                <span className="truncate">{sourceLabel(singleSelectedTool.source)}</span>
              </>
            ) : hasSelection ? (
              `已选 ${value.length} 个工具`
            ) : (
              '全部工具'
            )}
          </span>
          {!hasSelection && (
            <ChevronDown
              aria-hidden="true"
              className={cn(
                'size-3.5 shrink-0 text-muted transition-transform duration-150',
                open && 'rotate-180',
              )}
            />
          )}
        </Button>

        <Popover.Content
          className="w-60 rounded-xl border border-border/60 bg-overlay p-0 text-overlay-foreground shadow-surface"
          placement="bottom start"
        >
          <Popover.Dialog className="flex flex-col p-0 outline-none">
            <Popover.Heading className="sr-only">筛选工具</Popover.Heading>
            <div className="relative m-2 shrink-0">
              <input
                aria-label="搜索工具"
                autoFocus
                className="h-8 w-full rounded-lg border border-border bg-surface px-2.5 pr-8 text-sm text-foreground placeholder:text-muted focus:border-accent"
                placeholder="搜索工具"
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <Magnifier
                aria-hidden="true"
                className="pointer-events-none absolute right-2.5 top-2 size-4 text-muted"
              />
            </div>

            <div
              aria-label="工具筛选列表"
              className="max-h-64 overflow-y-auto px-2 pb-2 [scrollbar-width:thin]"
              role="listbox"
            >
              {!trimmedQuery && (
                <button
                  aria-selected={!hasSelection}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-surface-secondary',
                    !hasSelection && 'bg-surface-secondary/70 text-foreground',
                  )}
                  role="option"
                  type="button"
                  onClick={() => {
                    onChange([]);
                    handleOpenChange(false);
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">全部工具</span>
                </button>
              )}

              {filteredTools.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted">没有匹配的工具</p>
              ) : (
                filteredTools.map((tool) => {
                  const isSelected = selectedSet.has(tool.source);
                  return (
                    <button
                      aria-selected={isSelected}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-surface-secondary',
                        isSelected && 'bg-surface-secondary/80 text-foreground',
                      )}
                      key={tool.source}
                      role="option"
                      type="button"
                      onClick={() => toggleSource(tool.source)}
                    >
                      <ProviderIcon className="shrink-0" provider={tool.source} size={16} />
                      <span className="min-w-0 flex-1 truncate">
                        {sourceLabel(tool.source)}
                      </span>
                      {isSelected ? (
                        <Check aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          </Popover.Dialog>
        </Popover.Content>
      </Popover>

      {hasSelection ? (
        <Button
          aria-label="清空工具筛选"
          className={`${FILTER_CONTROL_HEIGHT} !w-fit !min-w-0 !rounded-l-none !rounded-r-full ps-2 pe-2.5`}
          size="sm"
          variant="tertiary"
          onPress={() => onChange([])}
        >
          <ButtonGroup.Separator />
          <Xmark className="size-3.5" />
        </Button>
      ) : null}
    </ButtonGroup>
  );
}
