import { startTransition, useOptimistic } from 'react';
import { Tabs } from '@heroui/react';
import { AlmostEqual, Gear, Globe } from '@gravity-ui/icons';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { hasAgentRouter } from '@/lib/agent-router';

type PanelTabKey = 'dashboard' | 'gateway' | 'settings';

function routeToTabKey(pathname: string): PanelTabKey {
  if (pathname === '/gateway') return 'gateway';
  if (pathname === '/settings') return 'settings';
  return 'dashboard';
}

/** Inline panel switcher for Tauri only. Hidden in CLI and online Web. */
export function PanelTabs() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const committedKey = routeToTabKey(pathname);
  const [selectedKey, setOptimisticKey] = useOptimistic(committedKey);

  // Gateway host exists only when the Tauri bridge injects `tud.runtime === 'tauri'`.
  if (!hasAgentRouter()) return null;

  function switchPanel(key: string | number) {
    const nextKey: PanelTabKey =
      key === 'gateway'
        ? 'gateway'
        : key === 'settings'
          ? 'settings'
          : 'dashboard';
    const to =
      nextKey === 'gateway'
        ? '/gateway'
        : nextKey === 'settings'
          ? '/settings'
          : '/dashboard';
    if (to === pathname) return;
    startTransition(() => {
      setOptimisticKey(nextKey);
      void navigate({ to });
    });
  }

  return (
    <Tabs
      className="w-fit shrink-0"
      orientation="horizontal"
      selectedKey={selectedKey}
      onSelectionChange={switchPanel}
    >
      {/* Fixed icon strip; hide HeroUI overflow chevrons that flicker on subpixel scrollWidth. */}
      <Tabs.ListContainer className="panel-tabs-fixed w-fit">
        <Tabs.List aria-label="面板切换" className="!h-8 !min-h-8 !gap-1 !p-1">
          <Tabs.Tab id="dashboard" aria-label="用量" className="!h-6 !min-h-6 !w-10 !min-w-10 !px-0 !py-0">
            <AlmostEqual className="size-4" aria-hidden="true" />
            <Tabs.Indicator />
          </Tabs.Tab>
          <Tabs.Tab id="gateway" aria-label="网关" className="!h-6 !min-h-6 !w-10 !min-w-10 !px-0 !py-0">
            <Globe className="size-4" aria-hidden="true" />
            <Tabs.Indicator />
          </Tabs.Tab>
          <Tabs.Tab id="settings" aria-label="设置" className="!h-6 !min-h-6 !w-10 !min-w-10 !px-0 !py-0">
            <Gear className="size-3.5" aria-hidden="true" />
            <Tabs.Indicator />
          </Tabs.Tab>
        </Tabs.List>
      </Tabs.ListContainer>
    </Tabs>
  );
}
