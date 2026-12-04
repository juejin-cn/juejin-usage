import { useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronLeft } from '@gravity-ui/icons';
import { Button } from '@heroui/react';
import { PanelHeaderPortal } from '@/components/PanelHeaderSlotContext';
import { PanelTabs } from '@/components/PanelTabs';
import { SettingsPanel } from '@/components/SettingsPanel';
import { ThemeToggle } from '@/components/ThemeToggle';
import { hasAgentRouter } from '@/lib/agent-router';
import { isCliBackend } from '@/lib/api';
import type { SettingsTabId } from '@/lib/shell-events';

/** Standalone settings route matching the dashboard body width and HeroUI card system. */
export function SettingsPage({ active = true }: { active?: boolean } = {}) {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { tab?: SettingsTabId };
  const activeTab: SettingsTabId = search.tab ?? 'sync';
  const showPanelTabs = hasAgentRouter();
  const cliBackend = isCliBackend();

  const handleTabChange = (nextTab: SettingsTabId) => {
    void navigate({
      to: '/settings',
      search: nextTab === 'sync' ? {} : { tab: nextTab },
      replace: true,
    });
  };

  return (
    <div className="flex w-full min-w-0 flex-col font-sans">
      <h1 className="sr-only">设置</h1>
      <PanelHeaderPortal
        active={active}
        fallback={
          <header className="sticky top-0 z-30 -mx-4 mb-3 flex min-h-8 flex-wrap items-center justify-between gap-3 bg-background px-4 py-2.5 [transform:translateZ(0)] sm:-mx-6 sm:px-6 md:-mx-12 md:px-12">
            <div className="flex items-center gap-3">
              {showPanelTabs ? (
                <PanelTabs />
              ) : (
                <Button
                  aria-label="返回用量"
                  className="!h-8 !min-h-8 cursor-pointer gap-1 !rounded-full px-3 text-xs font-normal"
                  size="sm"
                  variant="tertiary"
                  onPress={() => {
                    void navigate({ to: '/dashboard' });
                  }}
                >
                  <ChevronLeft className="size-3.5" aria-hidden="true" />
                  返回用量
                </Button>
              )}
            </div>
            {cliBackend ? <ThemeToggle /> : null}
          </header>
        }
      >
        {cliBackend ? (
          <div className="ml-auto flex items-center">
            <ThemeToggle />
          </div>
        ) : null}
      </PanelHeaderPortal>

      <SettingsPanel
        activeTab={activeTab}
        layout="page"
        onTabChange={handleTabChange}
      />
    </div>
  );
}
