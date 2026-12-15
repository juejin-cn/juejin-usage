import { useEffect, useState } from 'react';
import { Button, Input, Label, Surface, TextField, ToggleButton } from '@heroui/react';
import {
  currencyRateOverride,
  formatCost,
  getCurrencyState,
  refreshExchangeRate,
  setCurrencyDisplay,
  setCurrencyRateOverride,
  type CurrencyDisplay,
} from '@/lib/currency';
import { useCurrency } from '@/hooks/useCurrency';

const DISPLAY_OPTIONS: { id: CurrencyDisplay; label: string; hint: string }[] = [
  { id: 'usd', label: '美元', hint: '$' },
  { id: 'cny', label: '人民币', hint: '¥' },
  { id: 'both', label: '同时显示', hint: '¥ ≈ $' },
];

const RATE_SOURCE_LABEL = {
  default: '内置默认汇率',
  remote: '自动更新',
  manual: '手动填写',
} as const;

/** Display-only currency preference; never changes stored USD figures. */
export function CurrencySettings() {
  const currency = useCurrency();
  const [overrideInput, setOverrideInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    const override = currencyRateOverride();
    setOverrideInput(override == null ? '' : String(override));
  }, [currency.rateSource, currency.rate]);

  const applyOverride = () => {
    const trimmed = overrideInput.trim();
    if (!trimmed) {
      setCurrencyRateOverride(null);
      setStatus('已改回自动汇率');
      return;
    }
    const value = Number(trimmed);
    if (!Number.isFinite(value) || value <= 0) {
      setStatus('请输入大于 0 的汇率');
      return;
    }
    setCurrencyRateOverride(value);
    setStatus(`已使用手动汇率 1 USD = ${value} CNY`);
  };

  const refresh = async () => {
    setBusy(true);
    setStatus(null);
    const ok = await refreshExchangeRate({ force: true });
    setBusy(false);
    setStatus(
      ok
        ? `已更新为 1 USD = ${getCurrencyState().rate} CNY`
        : '汇率更新失败，继续使用最近一次成功汇率',
    );
  };

  return (
    <Surface className="rounded-xl p-4" variant="secondary">
      <h3 className="mb-1 text-sm font-medium text-foreground">显示币种</h3>
      <p className="mb-3 text-xs text-muted">
        只影响展示，账单与排行榜仍以美元计价。
      </p>

      <div
        aria-label="显示币种"
        className="flex flex-wrap gap-1.5"
        role="group"
      >
        {DISPLAY_OPTIONS.map((option) => (
          <ToggleButton
            className="transform-none! h-7 px-2.5 text-xs"
            isSelected={currency.display === option.id}
            key={option.id}
            onChange={() => setCurrencyDisplay(option.id)}
          >
            {option.label}
            <span className="text-[10px] text-muted">{option.hint}</span>
          </ToggleButton>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <span>
          当前汇率 1 USD = {currency.rate} CNY（
          {RATE_SOURCE_LABEL[currency.rateSource]}）
        </span>
        {currency.rateUpdatedAt ? (
          <span>
            · 更新于{' '}
            {new Date(currency.rateUpdatedAt).toLocaleString('zh-CN', {
              hour12: false,
            })}
          </span>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-muted">
        示例：$10.00 → {formatCost(10)}
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-2">
        <TextField className="w-40">
          <Label className="text-xs">手动汇率（留空自动）</Label>
          <Input
            className="mt-1 h-8"
            inputMode="decimal"
            placeholder="例如 7.2"
            value={overrideInput}
            onChange={(event) => setOverrideInput(event.target.value)}
          />
        </TextField>
        <Button
          className="h-8 min-h-8 px-3 text-xs"
          size="sm"
          variant="secondary"
          onPress={applyOverride}
        >
          保存汇率
        </Button>
        <Button
          className="h-8 min-h-8 px-3 text-xs"
          isDisabled={busy || currency.rateSource === 'manual'}
          size="sm"
          variant="ghost"
          onPress={() => void refresh()}
        >
          {busy ? '更新中…' : '立即更新汇率'}
        </Button>
      </div>

      {status ? (
        <p aria-live="polite" className="mt-2 text-xs text-muted">
          {status}
        </p>
      ) : null}
    </Surface>
  );
}
