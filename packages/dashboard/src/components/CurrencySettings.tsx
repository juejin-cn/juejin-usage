import {
  Button,
  Description,
  Input,
  Label,
  ListBox,
  Popover,
  Select,
  Surface,
  TextField,
} from '@heroui/react';
import { CircleHelp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useCurrency } from '@/hooks/useCurrency';
import {
  CURRENCIES,
  formatCurrencyRate,
  isValidRate,
  isCurrencyCode,
  MAX_RATE,
  MIN_RATE,
} from '@/lib/currency';

/**
 * Local display preference shared by Web, CLI and desktop dashboards.
 * Raw usage values stay in USD; only rendering changes.
 */
export function CurrencySettings() {
  const { currency, option, rate, setCurrency, setRate, resetRate } =
    useCurrency();
  const [rateOpen, setRateOpen] = useState(false);
  const [rateDraft, setRateDraft] = useState(() => String(rate));

  useEffect(() => {
    setRateDraft(String(rate));
  }, [rate]);

  const isBase = currency === 'USD';
  const rateText = isBase
    ? '以美元为基准计价'
    : `1 USD = ${formatCurrencyRate(rate)} ${currency}`;

  const commitRate = () => {
    const parsed = Number(rateDraft);
    if (isValidRate(parsed)) {
      setRate(parsed);
      setRateOpen(false);
      return;
    }
    setRateDraft(String(rate));
  };

  return (
    <Surface className="rounded-xl" variant="secondary">
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">货币</p>
          <div className="mt-1 flex items-center gap-1 text-xs text-muted">
            <span className="tabular-nums">{rateText}</span>
            {!isBase && (
              <Popover
                isOpen={rateOpen}
                onOpenChange={(open) => {
                  setRateOpen(open);
                  if (!open) setRateDraft(String(rate));
                }}
              >
                <Button
                  aria-label="调整汇率"
                  className="size-4 min-h-4 min-w-4 p-0 text-muted data-[hovered]:bg-transparent data-[hovered]:text-foreground"
                  isIconOnly
                  size="sm"
                  variant="ghost"
                >
                  <CircleHelp aria-hidden className="size-3.5" />
                </Button>
                <Popover.Content className="w-72" placement="bottom start">
                  <Popover.Dialog className="grid gap-3 p-3 outline-none">
                    <Popover.Heading className="text-sm font-medium">
                      汇率
                    </Popover.Heading>
                    <p className="text-xs text-muted">
                      预估费用按 1 USD 折算为{option.label}。参考汇率{' '}
                      {formatCurrencyRate(option.perUsd)}，可自行调整。
                    </p>
                    <TextField
                      fullWidth
                      name="currencyRate"
                      type="number"
                    >
                      <Label>1 USD = ? {currency}</Label>
                      <Input
                        fullWidth
                        inputMode="decimal"
                        max={MAX_RATE}
                        min={MIN_RATE}
                        step="0.0001"
                        value={rateDraft}
                        onChange={(event) => setRateDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') commitRate();
                        }}
                      />
                      <Description>
                        允许范围 {MIN_RATE}–{MAX_RATE}。
                      </Description>
                    </TextField>
                    <div className="flex justify-end gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => {
                          resetRate();
                          setRateOpen(false);
                        }}
                      >
                        恢复默认
                      </Button>
                      <Button size="sm" variant="primary" onPress={commitRate}>
                        保存
                      </Button>
                    </div>
                  </Popover.Dialog>
                </Popover.Content>
              </Popover>
            )}
          </div>
        </div>

        <Select
          aria-label="货币"
          className="w-44 shrink-0"
          value={currency}
          variant="secondary"
          onChange={(value) => {
            if (isCurrencyCode(value)) setCurrency(value);
          }}
        >
          <Select.Trigger className="w-full">
            <Select.Value>{({ selectedText }) => selectedText}</Select.Value>
            <Select.Indicator />
          </Select.Trigger>
          <Select.Popover>
            <ListBox aria-label="货币列表">
              {CURRENCIES.map((item) => (
                <ListBox.Item
                  id={item.code}
                  key={item.code}
                  textValue={`${item.label}（${item.symbol}）`}
                >
                  {item.label}（{item.symbol}）
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>
      </div>
    </Surface>
  );
}
