import { useCurrency } from '@/hooks/useCurrency';
import {
  displayCostAmount,
  formatCost,
  formatCostCaption,
  formatDisplayCost,
} from '@/lib/currency';
import { cn } from '@/lib/utils';

/** Primary cost, plus a second `≈ ¥` line when the preference is dual-currency. */
export function CostAmount({
  usd,
  align = 'end',
  className,
  captionClassName,
}: {
  usd: number;
  align?: 'start' | 'end';
  className?: string;
  captionClassName?: string;
}) {
  useCurrency();
  const caption = formatCostCaption(usd);
  const primary = formatDisplayCost(displayCostAmount(usd));

  return (
    <span
      className={cn(
        'inline-flex tabular-nums',
        caption && 'flex-col',
        align === 'end' ? 'items-end' : 'items-start',
        className,
      )}
      title={formatCost(usd)}
    >
      <span>{primary}</span>
      {caption ? (
        <span
          className={cn(
            'text-[11px] leading-4 font-normal opacity-80',
            captionClassName,
          )}
        >
          {caption}
        </span>
      ) : null}
    </span>
  );
}
