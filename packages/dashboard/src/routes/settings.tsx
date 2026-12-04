import { createFileRoute } from '@tanstack/react-router';
import { SettingsPage } from '@/pages/SettingsPage';
import type { SettingsTabId } from '@/lib/shell-events';

const VALID_TABS = new Set<SettingsTabId>([
  'sync',
  'subscription',
  'pet',
  'app',
  'about',
]);

export const Route = createFileRoute('/settings')({
  validateSearch: (search: Record<string, unknown>): { tab?: SettingsTabId } => {
    const raw = typeof search.tab === 'string' ? search.tab : undefined;
    return raw && VALID_TABS.has(raw as SettingsTabId)
      ? { tab: raw as SettingsTabId }
      : {};
  },
  component: SettingsPage,
});
