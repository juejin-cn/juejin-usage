import {
  Description,
  Input,
  Label,
  Surface,
  Switch,
  TextField,
} from '@heroui/react';
import { useEffect, useState } from 'react';
import { useCurrency } from '@/hooks/useCurrency';
import { MAX_USD_TO_CNY, MIN_USD_TO_CNY } from '@/lib/currency';

/**
 * Local display preference shared by Web, CLI and desktop dashboards.
 * Raw usage values stay in USD; only rendering changes.
 */
export function CurrencySettings() {
  const { currency, usdToCny, setCurrency, setUsdToCny, formatCost } =
    useCurrency();
  const [rateDraft, setRateDraft] = useState(() => String(usdToCny));
  const showCny = currency === 'CNY';

  useEffect(() => {
    setRateDraft(String(usdToCny));
  }, [usdToCny]);

  const commitRate = (raw: string) => {
    const parsed = Number(raw);
    if (
      Number.isFinite(parsed) &&
      parsed >= MIN_USD_TO_CNY &&
      parsed <= MAX_USD_TO_CNY
    ) {
      setUsdToCny(parsed);
      return;
    }
    setRateDraft(String(usdToCny));
  };

  return (
    <Surface className="rounded-xl p-4" variant="secondary">
      <h3 className="mb-3 text-sm font-medium text-foreground">费用显示</h3>
      <Switch
        id="currency-cny"
        isSelected={showCny}
        onChange={(selected) => setCurrency(selected ? 'CNY' : 'USD')}
      >
        <Switch.Content className="gap-2 text-sm font-normal text-foreground">
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
          以人民币显示预估费用
        </Switch.Content>
      </Switch>
      <p className="mt-2 text-xs text-muted">
        原始用量仍以美元计价，仅按汇率折算展示。
      </p>

      {showCny && (
        <div className="mt-3 max-w-xs">
          <TextField
            fullWidth
            name="usdToCnyRate"
            type="number"
          >
            <Label>汇率（1 USD = ? CNY）</Label>
            <Input
              fullWidth
              inputMode="decimal"
              max={MAX_USD_TO_CNY}
              min={MIN_USD_TO_CNY}
              step="0.01"
              value={rateDraft}
              onBlur={(event) => commitRate(event.target.value)}
              onChange={(event) => setRateDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitRate(event.currentTarget.value);
              }}
            />
            <Description>
              当前示例：$1.00 ≈ {formatCost(1)}
            </Description>
          </TextField>
        </div>
      )}
    </Surface>
  );
}
