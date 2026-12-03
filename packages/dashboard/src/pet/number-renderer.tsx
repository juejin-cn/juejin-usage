import { createRoot } from 'react-dom/client';
import { AnimatedNumber } from '../components/AnimatedNumber';
import { subscribeCurrency } from '../lib/currency';
import { formatCost, formatTokens } from '../lib/format';

/** Only the two numeric slots use React; sprite painting stays outside its render loop. */
export function createPetNumberRenderer(tokens: HTMLElement, cost: HTMLElement) {
  const tokenRoot = createRoot(tokens), costRoot = createRoot(cost);
  let target: { tokens: number; cost: number } | null = null;
  // Currency changes do not alter the usage numbers, so repaint the cost slot
  // from the retained target instead of waiting for the next data sync.
  const stopCurrency = subscribeCurrency(() => {
    if (target) costRoot.render(<AnimatedNumber value={target.cost} format={formatCost} />);
  });
  function clear() { target = null; tokenRoot.render(null); costRoot.render(null); }
  return {
    update(next: { tokens: number; cost: number }) {
      if (target?.tokens === next.tokens && target?.cost === next.cost) return;
      target = next;
      tokenRoot.render(<AnimatedNumber value={next.tokens} format={formatTokens} animateFromZero />);
      costRoot.render(<AnimatedNumber value={next.cost} format={formatCost} animateFromZero />);
    },
    loading() { target = null; tokenRoot.render('…'); costRoot.render('…'); },
    error() { target = null; tokenRoot.render('--'); costRoot.render('--'); },
    clear,
    dispose() { stopCurrency(); tokenRoot.unmount(); costRoot.unmount(); },
  };
}
