import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigate } from '@tanstack/react-router';
// Sidebar / FAB chrome temporarily hidden — actions moved to FilterChromeActions.
// import {
//   AppSidebar,
//   readSidebarCollapsed,
//   writeSidebarCollapsed,
// } from './AppSidebar';
import { AboutModal } from './AboutModal';
import { AIGatewayCard } from './AIGatewayCard';
import { FpsMonitorOverlay } from './FpsMonitorOverlay';
import { PanelHeaderSlotProvider } from './PanelHeaderSlotContext';
import { PanelTabs } from './PanelTabs';
import { TauriUpdateNotice } from './TauriUpdateStatus';
import { TauriTitleBar } from './TauriTitleBar';
import { TauriRuntimeStatus } from './TauriRuntimeStatus';
import { AppToastProvider } from './AppToastContext';
// import { MobileActionBubble } from './MobileActionBubble';
import { ServerLoginGate } from './ServerLoginGate';
import { ServerTopNav } from './ServerTopNav';
import { UsageReceiptModal } from './UsageReceiptModal';
import { DashboardPage } from '@/pages/DashboardPage';
import { SettingsPage } from '@/pages/SettingsPage';
import {
  InstallGuideUiProvider,
  type InstallGuideUiContextValue,
} from '@/hooks/InstallGuideUiContext';
import { JuejinAuthProvider } from '@/hooks/JuejinAuthContext';
import { ShareSnapshotProvider } from '@/hooks/ShareSnapshotContext';
import { useJuejinClientLinkFlow } from '@/hooks/useJuejinClientLinkFlow';
import { ensureCurrencyStorageSync } from '@/hooks/useCurrency';
import { refreshExchangeRate } from '@/lib/currency';
import { hasAgentRouter } from '@/lib/agent-router';
import {
  fetchConfig,
  fetchInstallGuide,
  isCliBackend,
  type InstallGuideResponse,
} from '@/lib/api';
import { TALLY_LOCAL_ONLY } from '@/lib/tally-mode';
import {
  openJuejinLogin,
  resolveClientLinkSearch,
} from '@/lib/juejin-client-link';
import { getTauriDesktopBridge } from '@/lib/tauri-desktop';
import {
  OPEN_SETTINGS_EVENT,
  type OpenSettingsDetail,
} from '@/lib/shell-events';
import { cn } from '@/lib/utils';

const AUTO_INSTALL_GUIDE_KEY = 'tud.installGuideAutoOpened';
const AUTO_JUEJIN_LOGIN_KEY = 'tud.autoJuejinLoginPrompted';

type KeepAlivePanel = '/dashboard' | '/gateway' | '/settings';

const PANEL_ORDER: Record<KeepAlivePanel, number> = {
  '/dashboard': 0,
  '/gateway': 1,
  '/settings': 2,
};

const MemoDashboardPage = memo(DashboardPage);
const MemoAIGatewayCard = memo(AIGatewayCard);
const MemoSettingsPage = memo(SettingsPage);

function isKeepAlivePanel(
  path: string,
  allowGateway: boolean,
): path is KeepAlivePanel {
  return (
    path === '/dashboard' ||
    path === '/settings' ||
    (allowGateway && path === '/gateway')
  );
}

/** Root shell: filter chrome actions + nested route outlet. */
export function AppShell() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  // const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [hasScrolled, setHasScrolled] = useState(false);
  const [headerSlotEl, setHeaderSlotEl] = useState<HTMLDivElement | null>(null);
  const scrollMarkerRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scrollPositionsRef = useRef<Record<string, number>>({});
  const activePathRef = useRef(pathname);
  const panelDirectionRef = useRef<'initial' | 'forward' | 'backward'>('initial');
  const [installGuide, setInstallGuide] = useState<InstallGuideResponse | null>(
    null,
  );
  const [installGuideReady, setInstallGuideReady] = useState(false);
  const cliBackend = isCliBackend();
  const tauriDesktop = Boolean(getTauriDesktopBridge());
  const hasDesktopTabs = hasAgentRouter();
  const activeKeepAlive: KeepAlivePanel | null =
    cliBackend && isKeepAlivePanel(pathname, hasDesktopTabs) ? pathname : null;
  if (
    activeKeepAlive &&
    activePathRef.current !== pathname &&
    isKeepAlivePanel(activePathRef.current, hasDesktopTabs)
  ) {
    panelDirectionRef.current =
      PANEL_ORDER[activeKeepAlive] >= PANEL_ORDER[activePathRef.current]
        ? 'forward'
        : 'backward';
  }
  const showPersistentTopBar = hasDesktopTabs && activeKeepAlive !== null;
  const [mountedPanels, setMountedPanels] = useState<KeepAlivePanel[]>(() =>
    activeKeepAlive ? [activeKeepAlive] : [],
  );
  if (activeKeepAlive && !mountedPanels.includes(activeKeepAlive)) {
    setMountedPanels((prev) =>
      prev.includes(activeKeepAlive) ? prev : [...prev, activeKeepAlive],
    );
  }
  const showScrollShade = cliBackend && !tauriDesktop;
  const {
    authStatus,
    userId,
    userName,
    avatarLarge,
    refreshAuth,
    toastQueue,
    ToastProvider,
  } = useJuejinClientLinkFlow();

  useEffect(() => {
    const bridge=getTauriDesktopBridge();if(!bridge)return;
    const restore=()=>{void bridge.takePendingSettings().then(tab=>{if(tab)window.dispatchEvent(new CustomEvent('tud:open-settings',{detail:{tab}}));}).catch(()=>{});};
    restore();window.addEventListener('tud:open-settings',restore);
    return()=>window.removeEventListener('tud:open-settings',restore);
  }, []);

  // Display currency: follow other windows and refresh a stale USD→CNY rate.
  useEffect(() => {
    ensureCurrencyStorageSync();
    void refreshExchangeRate();
  }, []);

  useEffect(() => {
    if (!getTauriDesktopBridge()) return;
    const onSyncResult = (event: Event) => {
      const result = (event as CustomEvent<{ ok: boolean; message?: string }>).detail;
      toastQueue.add(result.ok
        ? { title: '同步完成', variant: 'success' }
        : { title: '同步失败', description: result.message, variant: 'danger' });
    };
    window.addEventListener('tud:desktop-sync-result', onSyncResult);
    return () => window.removeEventListener('tud:desktop-sync-result', onSyncResult);
  }, [toastQueue]);

  // useEffect(() => {
  //   setSidebarCollapsed(readSidebarCollapsed());
  // }, []);

  useEffect(() => {
    const onOpenSettings = (event: Event) => {
      const detail = (event as CustomEvent<OpenSettingsDetail>).detail;
      void navigate({
        to: '/settings',
        search: detail?.tab ? { tab: detail.tab } : {},
      });
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
  }, [navigate]);

  useLayoutEffect(() => {
    const prevPath = activePathRef.current;
    if (prevPath === pathname) return;
    const container = scrollContainerRef.current;
    if (container) {
      scrollPositionsRef.current[prevPath] = container.scrollTop;
      const nextTop = scrollPositionsRef.current[pathname] ?? 0;
      if (container.scrollTop !== nextTop) {
        container.scrollTop = nextTop;
      }
    }
    activePathRef.current = pathname;
    if (
      headerSlotEl?.animate &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      headerSlotEl.animate(
        [
          { opacity: 0, transform: 'translate3d(0, -2px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ],
        {
          duration: 220,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        },
      );
    }
  }, [pathname, headerSlotEl]);

  useEffect(() => {
    const root = scrollContainerRef.current;
    const marker = scrollMarkerRef.current;
    if (!root || !marker) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setHasScrolled(!entry.isIntersecting);
      },
      { root },
    );
    observer.observe(marker);
    return () => observer.disconnect();
  }, [showScrollShade]);

  // Preserve the existing client association flow: on a fresh CLI launch,
  // prompt once when no linked Juejin account exists.
  useEffect(() => {
    if (TALLY_LOCAL_ONLY) return;
    if (!cliBackend) return;
    if (resolveClientLinkSearch().userId) return;
    void (async () => {
      try {
        const config = await fetchConfig();
        if (config.readOnly || config.juejin.userId) return;
        if (sessionStorage.getItem(AUTO_JUEJIN_LOGIN_KEY)) return;
        sessionStorage.setItem(AUTO_JUEJIN_LOGIN_KEY, '1');
        await openJuejinLogin();
      } catch {
        // The manual association action remains available.
      }
    })();
  }, [cliBackend]);

  // Server mode: ask the cloud whether the current user should see the
  // installation guide. Only fires once authentication is ready to avoid
  // a 401 when the token is still being hydrated.
  useEffect(() => {
    if (cliBackend) return;
    if (authStatus !== 'authenticated') {
      setInstallGuide(null);
      // Guest / logged-out: entry is still shown; treat as no usage data.
      setInstallGuideReady(true);
      return;
    }
    let cancelled = false;
    setInstallGuideReady(false);
    void fetchInstallGuide()
      .then((result) => {
        if (!cancelled) {
          setInstallGuide(result);
          setInstallGuideReady(true);
        }
      })
      .catch(() => {
        // Guide lookup is best-effort: still show the download entry.
        if (!cancelled) {
          setInstallGuide(null);
          setInstallGuideReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cliBackend, authStatus]);

  // Auto-open download page once for users who should see the guide.
  useEffect(() => {
    if (cliBackend) return;
    if (!installGuide?.shouldShowGuide) return;
    if (pathname === '/download') return;
    if (localStorage.getItem(AUTO_INSTALL_GUIDE_KEY)) return;
    localStorage.setItem(AUTO_INSTALL_GUIDE_KEY, '1');
    void navigate({ to: '/download', replace: true });
  }, [cliBackend, installGuide?.shouldShowGuide, navigate, pathname]);

  const installGuideUiValue = useMemo<InstallGuideUiContextValue>(
    () => ({
      // Web shell always exposes the entry; guests count as ready with no data.
      ready: cliBackend
        ? false
        : installGuideReady || authStatus !== 'authenticated',
      hasUserData: installGuide?.reason === 'active',
      reason:
        installGuide?.reason === 'uninstalled'
          ? 'uninstalled'
          : installGuide?.reason === 'active'
            ? 'active'
            : 'new_user',
    }),
    [authStatus, cliBackend, installGuide, installGuideReady],
  );

  // const toggleSidebarCollapsed = () => {
  //   setSidebarCollapsed((prev) => {
  //     const next = !prev;
  //     writeSidebarCollapsed(next);
  //     return next;
  //   });
  // };

  return (
    <AppToastProvider queue={toastQueue}>
      <JuejinAuthProvider
        authStatus={authStatus}
        userId={userId}
        userName={userName}
        avatarLarge={avatarLarge}
      >
        <InstallGuideUiProvider value={installGuideUiValue}>
          <ShareSnapshotProvider>
            <div className={cn('flex h-svh min-w-0 max-w-full flex-col overflow-hidden bg-background text-foreground', tauriDesktop && 'tauri-desktop')}>
              <ToastProvider placement="top end" queue={toastQueue} />
              <TauriTitleBar />
              <TauriRuntimeStatus />
              <TauriUpdateNotice />
              {showScrollShade && (
                <div
                  aria-hidden="true"
                  className={cn(
                    'pointer-events-none fixed inset-x-0 top-0 z-40 h-8',
                    'transition-colors duration-150',
                    hasScrolled ? 'bg-white/35 dark:bg-black/30' : 'bg-transparent',
                  )}
                />
              )}
              {!cliBackend && (
                <ServerTopNav
                  authStatus={authStatus}
                  avatarLarge={avatarLarge}
                  pathname={pathname}
                  userName={userName}
                />
              )}
              <div
                ref={scrollContainerRef}
                className={cn(
                  'relative min-h-0 flex-1 overflow-x-hidden overscroll-none',
                  pathname === '/pricing'
                    ? 'overflow-y-hidden'
                    : 'overflow-y-auto [scrollbar-gutter:stable]',
                )}
              >
                {showScrollShade && (
                  <div
                    aria-hidden="true"
                    ref={scrollMarkerRef}
                    className="pointer-events-none absolute inset-x-0 top-0 h-[4px]"
                  />
                )}
                {/* {cliBackend ? (
              <aside
                className="fixed top-1/2 z-30 hidden -translate-x-full -translate-y-1/2 min-[1488px]:block"
                style={{
                  left: `max(0.75rem, calc(50% - ${CONTENT_HALF_PX}px - ${SIDEBAR_CONTENT_GAP}))`,
                }}
              >
                <AppSidebar
                  collapsed={sidebarCollapsed}
                  onToggleCollapsed={toggleSidebarCollapsed}
                />
              </aside>
            ) : null} */}

                <PanelHeaderSlotProvider
                  enabled={showPersistentTopBar}
                  slotEl={headerSlotEl}
                >
                  <div
                    className={cn(
                      'relative mx-auto w-full px-4 sm:px-6 md:px-12',
                      showPersistentTopBar ? 'pt-0' : 'pt-4 sm:pt-6',
                      pathname === '/download' ? 'max-w-328' : 'max-w-240',
                      cliBackend ? 'pb-12 min-[1040px]:pb-10' : 'pb-10',
                    )}
                  >
                    {showPersistentTopBar && (
                      <header className="sticky top-0 z-30 -mx-4 mb-3 flex min-h-[52px] min-w-0 select-none flex-wrap items-center gap-2 bg-background px-4 py-2.5 [transform:translateZ(0)] sm:-mx-6 sm:px-6 md:-mx-12 md:px-12">
                        <PanelTabs />
                        <div
                          ref={setHeaderSlotEl}
                          className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-2"
                        />
                      </header>
                    )}

                    <main
                      data-panel-content
                      className="relative min-w-0 w-full"
                    >
                      {mountedPanels.map((panel) => {
                        const isActive = activeKeepAlive === panel;
                        const enterClass =
                          panelDirectionRef.current === 'forward'
                            ? 'panel-enter-forward'
                            : panelDirectionRef.current === 'backward'
                              ? 'panel-enter-backward'
                              : 'panel-fade-in';
                        return (
                          <div
                            key={panel}
                            aria-hidden={!isActive}
                            className={
                              isActive
                                ? `${enterClass} min-w-0 w-full`
                                : 'pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden [content-visibility:hidden]'
                            }
                            inert={!isActive}
                          >
                            {panel === '/dashboard' ? (
                              <MemoDashboardPage active={isActive} />
                            ) : panel === '/gateway' ? (
                              <MemoAIGatewayCard active={isActive} />
                            ) : (
                              <MemoSettingsPage active={isActive} />
                            )}
                          </div>
                        );
                      })}

                      {activeKeepAlive === null &&
                        (!cliBackend &&
                        authStatus === 'unauthenticated' &&
                        pathname === '/dashboard' ? (
                          <ServerLoginGate
                            loading={false}
                            onDownload={() => {
                              void navigate({ to: '/download' });
                            }}
                            onRetry={refreshAuth}
                          />
                        ) : (
                          <Outlet />
                        ))}
                    </main>
                  </div>
                </PanelHeaderSlotProvider>

                {/* {cliBackend ? <MobileActionBubble /> : null} */}

                <AboutModal
                  hideTrigger
                  isOpen={aboutOpen}
                  onOpenChange={setAboutOpen}
                />
                <UsageReceiptModal />
              </div>
              {import.meta.env.DEV ? <FpsMonitorOverlay /> : null}
            </div>
          </ShareSnapshotProvider>
        </InstallGuideUiProvider>
      </JuejinAuthProvider>
    </AppToastProvider>
  );
}
