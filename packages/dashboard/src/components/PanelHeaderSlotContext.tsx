import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface PanelHeaderSlotContextValue {
  /** Whether the shell renders a persistent top bar with PanelTabs on the left. */
  enabled: boolean;
  /** Right-side DOM container inside the persistent top bar. */
  slotEl: HTMLDivElement | null;
}

const PanelHeaderSlotContext = createContext<PanelHeaderSlotContextValue>({
  enabled: false,
  slotEl: null,
});

export function PanelHeaderSlotProvider({
  enabled,
  slotEl,
  children,
}: PanelHeaderSlotContextValue & { children: ReactNode }) {
  return (
    <PanelHeaderSlotContext.Provider value={{ enabled, slotEl }}>
      {children}
    </PanelHeaderSlotContext.Provider>
  );
}

export function usePanelHeaderSlot(): PanelHeaderSlotContextValue {
  return useContext(PanelHeaderSlotContext);
}

/**
 * Renders route-specific controls into the persistent desktop top bar when active.
 * Falls back to rendering `fallback` inline in CLI / Web shells that don't mount
 * the persistent desktop header.
 */
export function PanelHeaderPortal({
  active = true,
  children,
  fallback,
}: {
  active?: boolean;
  children: ReactNode;
  fallback: ReactNode;
}) {
  const { enabled, slotEl } = usePanelHeaderSlot();
  if (!enabled) return <>{fallback}</>;
  if (!active || !slotEl) return null;
  return createPortal(children, slotEl);
}
