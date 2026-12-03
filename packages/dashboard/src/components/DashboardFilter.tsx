import { PanelTabs } from './PanelTabs';
import { type ComponentType, startTransition, useMemo, useOptimistic, useState } from 'react';
import { Xmark } from '@gravity-ui/icons';
import {
  Button,
  ButtonGroup,
  Label,
  ListBox,
  Popover,
  Select,
  Tabs,
} from '@heroui/react';
import { DashboardDateRangePicker } from '@/components/DashboardDateRangePicker';
import { FilterChromeActions } from '@/components/FilterChromeActions';
import { ProviderIcon } from '@/components/ProviderIcon';
import type { DashboardToolUsageRow } from '@/lib/dashboard-mock-data';
import {
  DASHBOARD_RANGE_DAYS,
  DASHBOARD_RANGE_OPTIONS,
  type DashboardDateRange,
  type DashboardRange,
} from '@/lib/dashboard-range';
import { sourceLabel } from '@/lib/tokens';

export { DASHBOARD_RANGE_DAYS, DASHBOARD_RANGE_OPTIONS as RANGE_OPTIONS };
export type { DashboardRange };

const FILTER_CONTROL_HEIGHT = '!h-8 !min-h-8';

const RANGE_SELECT_OPTIONS: readonly { id: DashboardRange; label: string }[] = [
  ...DASHBOARD_RANGE_OPTIONS,
  { id: 'custom', label: '自定义' },
];

export interface DashboardRangeControlProps {
  value: DashboardRange;
  onChange: (value: DashboardRange) => void;
  disabled: boolean;
  customRange?: DashboardDateRange | null;
  minDate?: string;
  maxDate?: string;
  onCustomRangeApply?: (range: DashboardDateRange) => void;
}

export function DashboardFilter({
  value,
  onChange,
  tools,
  selectedTools,
  onToolsChange,
  disabled = false,
  customRange = null,
  minDate,
  maxDate,
  onCustomRangeApply,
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
  customRange?: DashboardDateRange | null;
  minDate?: string;
  maxDate?: string;
  onCustomRangeApply?: (range: DashboardDateRange) => void;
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

  return (
    <div className="mb-5 flex min-w-0 select-none flex-wrap items-center gap-2" aria-label="筛选条件">
      <PanelTabs />
      <RangeControl
        customRange={customRange}
        disabled={disabled}
        maxDate={maxDate}
        minDate={minDate}
        onCustomRangeApply={onCustomRangeApply}
        value={selectedRange}
        onChange={handleRangeChange}
      />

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
    </div>
  );
}

function DefaultRangeControl({
  disabled,
  value,
  onChange,
  customRange = null,
  minDate = '1970-01-01',
  maxDate,
  onCustomRangeApply,
}: DashboardRangeControlProps) {
  const [desktopPickerOpen, setDesktopPickerOpen] = useState(false);
  const [mobilePickerOpen, setMobilePickerOpen] = useState(false);
  const applyCustomRange = (range: DashboardDateRange) => {
    onCustomRangeApply?.(range);
    if (value !== 'custom') onChange('custom');
  };
  const customActive = value === 'custom';

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 sm:hidden">
        <RangeSelect
          disabled={disabled}
          value={value}
          onChange={onChange}
          onCustomRequest={() => setMobilePickerOpen(true)}
        />
        <CustomRangePopover
          compact
          customRange={customRange}
          disabled={disabled}
          maxDate={maxDate}
          minDate={minDate}
          open={mobilePickerOpen}
          onOpenChange={setMobilePickerOpen}
          onApply={applyCustomRange}
        />
      </div>
      <div className="hidden shrink-0 items-center gap-1 sm:flex">
        <Tabs
          className="w-fit shrink-0 text-center"
          selectedKey={value === 'custom' ? '' : value}
          onSelectionChange={(key) => onChange(String(key) as DashboardRange)}
        >
          <Tabs.ListContainer>
            <Tabs.List
              aria-label="时间范围"
              className="w-fit *:h-6 *:w-fit *:px-3 *:text-sm *:font-normal *:data-[selected=true]:text-accent-foreground"
            >
              {DASHBOARD_RANGE_OPTIONS.map((option) => (
                <Tabs.Tab id={option.id} key={option.id}>
                  <span className="text-xs font-normal">{option.label}</span>
                  <Tabs.Indicator className="bg-accent" />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        <CustomRangePopover
          customRange={customRange}
          disabled={disabled}
          maxDate={maxDate}
          minDate={minDate}
          open={desktopPickerOpen}
          active={customActive}
          onOpenChange={setDesktopPickerOpen}
          onApply={applyCustomRange}
        />
      </div>
    </>
  );
}

function CustomRangePopover({
  compact = false,
  customRange,
  minDate,
  maxDate,
  open,
  active = false,
  disabled,
  onOpenChange,
  onApply,
}: {
  compact?: boolean;
  customRange?: DashboardDateRange | null;
  minDate?: string;
  maxDate?: string;
  open: boolean;
  active?: boolean;
  disabled: boolean;
  onOpenChange: (open: boolean) => void;
  onApply: (range: DashboardDateRange) => void;
}) {
  return (
    <Popover isOpen={open && !disabled} onOpenChange={onOpenChange}>
      <Button
        aria-label="自定义时间范围"
        className={
          compact
            ? 'size-8 min-h-8 min-w-8 rounded-full p-0 text-muted data-[hovered]:text-foreground'
            : `h-6 min-h-6 rounded-full px-3 text-xs font-normal ${
                active
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted data-[hovered]:bg-surface-secondary data-[hovered]:text-foreground'
              }`
        }
        isDisabled={disabled}
        isIconOnly={compact}
        size="sm"
        variant={compact ? 'secondary' : 'ghost'}
      >
        {compact ? (
          <CalendarIcon />
        ) : (
          <span className="flex items-center gap-1">
            <CalendarIcon />
            自定义
          </span>
        )}
      </Button>
      <Popover.Content
        className="max-h-[calc(100vh-2rem)] w-[min(38rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border-0 bg-overlay p-4 text-overlay-foreground shadow-surface"
        placement="bottom start"
      >
        <Popover.Dialog className="outline-none">
          <Popover.Heading className="sr-only">自定义时间范围</Popover.Heading>
          {open ? (
            <DashboardDateRangePicker
              initialRange={customRange}
              maxDate={maxDate}
              minDate={minDate}
              onApply={(range) => {
                onApply(range);
                onOpenChange(false);
              }}
              onCancel={() => onOpenChange(false)}
            />
          ) : null}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}

function CalendarIcon() {
  return (
    <svg
      aria-hidden="true"
      className="size-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.6"
      viewBox="0 0 16 16"
    >
      <rect width="12" height="11" x="2" y="3" rx="2" />
      <path d="M5 1.5v3M11 1.5v3M2 6.5h12" />
    </svg>
  );
}

function RangeSelect({
  disabled,
  onChange,
  onCustomRequest,
  value,
}: {
  disabled: boolean;
  onChange: (value: DashboardRange) => void;
  onCustomRequest: () => void;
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
        const next = String(key) as DashboardRange;
        if (next === 'custom') {
          onCustomRequest();
          return;
        }
        onChange(next);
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
          {RANGE_SELECT_OPTIONS.map((option) => (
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

/** The dashboard's single, compact multi-select entry point for tools. */
export function ToolChannelSelect({
  tools,
  selectedTools,
  onChange,
}: {
  tools: DashboardToolUsageRow[];
  selectedTools: string[];
  onChange: (sources: string[]) => void;
}) {
  const availableSources = useMemo(
    () => new Set(tools.map((tool) => tool.source)),
    [tools],
  );
  const value = selectedTools.filter((source) => availableSources.has(source));
  const hasSelection = value.length > 0;

  return (
    <ButtonGroup className="shrink-0">
      <Select
        aria-label="筛选渠道"
        className="w-fit max-w-52 text-xs"
        selectionMode="multiple"
        value={value}
        variant="secondary"
        onChange={(keys) => {
          const next = Array.isArray(keys)
            ? keys.map(String)
            : keys == null
              ? []
              : [String(keys)];
          onChange(next.filter((source) => availableSources.has(source)));
        }}
      >
        <Label className="sr-only">渠道</Label>
        <Select.Trigger
          className={`${FILTER_CONTROL_HEIGHT} !w-fit !min-w-28 max-w-52 ps-4 pe-10 !text-xs font-normal ${
            hasSelection ? '!rounded-r-none' : '!rounded-full'
          }`}
        >
          <Select.Value className="min-w-0 max-w-40 !text-xs">
            {({ state }) => {
              const selected = state.selectedItems
                .map((item) => tools.find((tool) => tool.source === item.key))
                .filter((tool): tool is DashboardToolUsageRow => Boolean(tool));
              if (selected.length === 0) return '全部渠道';
              if (selected.length > 1) return `已选 ${selected.length} 个渠道`;

              const [tool] = selected;
              return tool ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  <ProviderIcon provider={tool.source} size={18} />
                  <span className="truncate">{sourceLabel(tool.source)}</span>
                </span>
              ) : '全部渠道';
            }}
          </Select.Value>
          <Select.Indicator className="size-3.5 text-muted" />
        </Select.Trigger>
        <Select.Popover
          className="w-50 rounded-xl bg-surface shadow-md"
          placement="bottom start"
        >
          <ListBox aria-label="渠道列表" selectionMode="multiple">
            {tools.map((tool) => (
              <ListBox.Item
                className="py-1 rounded-lg px-1.5 text-xs gap-2!"
                id={tool.source}
                key={tool.source}
                textValue={sourceLabel(tool.source)}
              >
                <span className="flex size-6 shrink-0 items-center justify-center rounded-md ">
                  <ProviderIcon provider={tool.source} size={18} />
                </span>
                <span className="min-w-0 flex-1 truncate font-medium">
                  {sourceLabel(tool.source)}
                </span>
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
          </ListBox>
        </Select.Popover>
      </Select>
      {hasSelection ? (
        <Button
          aria-label="清空渠道筛选"
          className={`${FILTER_CONTROL_HEIGHT} !w-8 !min-w-8 !rounded-l-none !rounded-r-full p-0`}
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
