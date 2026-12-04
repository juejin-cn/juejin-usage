import { ListBox, Select, Surface, Switch, Tabs } from '@heroui/react';
import { useEffect, useState } from 'react';
import {
  getTauriDesktopBridge,
  type TauriDockMode,
  type TauriPetPreferences,
  type TauriStartupSettings,
} from '@/lib/tauri-desktop';
import { StatusBanner } from './StatusBanner';

/** Keep the application controls in the same order and layout as Electron. */
export function TauriAppSettings() {
  const bridge = getTauriDesktopBridge();
  const [settings, setSettings] = useState<TauriStartupSettings | null>(null);
  const [prefs, setPrefs] = useState<TauriPetPreferences | null>(null);
  const [startupBusy, setStartupBusy] = useState(false);
  const [trayBusy, setTrayBusy] = useState(false);
  const [startupError, setStartupError] = useState<string | null>(null);
  const [trayError, setTrayError] = useState<string | null>(null);

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    let receivedStartup = false;
    let receivedPrefs = false;
    const stopStartup = bridge.onStartupSettings(value => {
      receivedStartup = true;
      if (alive) { setSettings(value); setStartupError(null); }
    });
    const stopPrefs = bridge.onPetPreferences(value => {
      receivedPrefs = true;
      if (alive) { setPrefs(value); setTrayError(null); }
    });
    void bridge.getStartupSettings()
      .then(value => { if (alive && !receivedStartup) setSettings(value); })
      .catch(() => { if (alive && !receivedStartup) setStartupError('加载开机自启设置失败'); });
    if (bridge.platform === 'darwin') {
      void bridge.getPetPreferences()
        .then(value => { if (alive && !receivedPrefs) setPrefs(value); })
        .catch(() => { if (alive && !receivedPrefs) setTrayError('加载托盘用量设置失败'); });
    }
    return () => { alive = false; stopStartup(); stopPrefs(); };
  }, [bridge]);

  if (!bridge) return null;
  const updateStartup = async (changes: { openAtLogin?: boolean; launchHidden?: boolean; dockMode?: TauriDockMode }) => {
    if (startupBusy) return;
    setStartupBusy(true); setStartupError(null);
    try { setSettings(await bridge.setStartupSettings(changes)); }
    catch (reason) { setStartupError(reason instanceof Error ? reason.message : '更新启动设置失败，请重试'); }
    finally { setStartupBusy(false); }
  };
  const updateTray = async (changes: Partial<TauriPetPreferences>) => {
    if (trayBusy) return;
    setTrayBusy(true); setTrayError(null);
    try { setPrefs(await bridge.setPetPreferences(changes)); }
    catch (reason) { setTrayError(reason instanceof Error ? reason.message : '更新托盘用量设置失败，请重试'); }
    finally { setTrayBusy(false); }
  };
  const openAtLogin = settings?.openAtLogin ?? true;
  const launchHidden = settings?.launchHidden ?? true;
  const dockMode: TauriDockMode = settings?.dockMode ?? 'window';
  const showTrayUsage = prefs?.showTrayUsage ?? true;
  const startupDisabled = !settings?.supported || startupBusy;
  const dockDisabled = startupBusy;
  const trayDisabled = !prefs || trayBusy;

  return (
    <Surface className="rounded-xl p-4" variant="secondary">
      <h3 className="mb-3 text-sm font-medium text-foreground">启动与托盘</h3>
      {startupError && <StatusBanner tone="error" title={startupError} />}
      {trayError && <StatusBanner tone="error" title={trayError} />}
      <div className="flex flex-col gap-3.5">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <span className="text-sm text-foreground">开机时自动启动</span>
            {settings && !settings.supported && (
              <p className="mt-0.5 text-xs text-muted">需在 release 应用中配置</p>
            )}
          </div>
          <Switch
            aria-label="开机时自动启动"
            id="desktop-open-at-login"
            isDisabled={startupDisabled}
            isSelected={openAtLogin}
            size="sm"
            onChange={(value) => {
              void updateStartup({ openAtLogin: value });
            }}
          >
            <Switch.Content>
              <Switch.Control className="ring-1 ring-inset ring-border/70">
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
          </Switch>
        </div>

        {openAtLogin && (
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <span className="text-sm text-foreground">静默启动</span>
              <p className="mt-0.5 text-xs text-muted">开机后只出现托盘，不弹出主窗口</p>
            </div>
            <Switch
              aria-label="静默启动"
              id="desktop-launch-hidden"
              isDisabled={startupDisabled}
              isSelected={launchHidden}
              size="sm"
              onChange={(value) => {
                void updateStartup({ launchHidden: value });
              }}
            >
              <Switch.Content>
                <Switch.Control className="ring-1 ring-inset ring-border/70">
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          </div>
        )}

        {bridge.platform === 'darwin' && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm text-foreground">显示程序坞</span>
              <Tabs
                aria-label="显示程序坞"
                className="w-fit shrink-0"
                isDisabled={dockDisabled}
                selectedKey={dockMode}
                onSelectionChange={(key) => {
                  const next = String(key);
                  if (next === 'hide' || next === 'window' || next === 'show') {
                    void updateStartup({ dockMode: next });
                  }
                }}
              >
                <Tabs.ListContainer className="panel-tabs-fixed w-fit">
                  <Tabs.List
                    aria-label="显示程序坞"
                    className="!h-8 !min-h-8 !w-auto !gap-0.5 !p-1"
                  >
                    <Tabs.Tab
                      id="hide"
                      className="!h-6 !min-h-6 !w-auto shrink-0 whitespace-nowrap px-3 text-xs font-normal"
                    >
                      隐藏
                      <Tabs.Indicator />
                    </Tabs.Tab>
                    <Tabs.Tab
                      id="window"
                      className="!h-6 !min-h-6 !w-auto shrink-0 whitespace-nowrap px-3 text-xs font-normal"
                    >
                      跟随窗口
                      <Tabs.Indicator />
                    </Tabs.Tab>
                    <Tabs.Tab
                      id="show"
                      className="!h-6 !min-h-6 !w-auto shrink-0 whitespace-nowrap px-3 text-xs font-normal"
                    >
                      显示
                      <Tabs.Indicator />
                    </Tabs.Tab>
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>
            </div>

            <div className="flex items-center justify-between gap-4">
              <span className="text-sm text-foreground">在菜单栏托盘显示今日用量</span>
              <Switch
                aria-label="在菜单栏托盘显示今日用量"
                id="desktop-show-tray-usage"
                isDisabled={trayDisabled}
                isSelected={showTrayUsage}
                size="sm"
                onChange={(value) => {
                  void updateTray({ showTrayUsage: value });
                }}
              >
                <Switch.Content>
                  <Switch.Control className="ring-1 ring-inset ring-border/70">
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>
            </div>

            {showTrayUsage && (
              <>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm text-muted">菜单栏显示方式</span>
                  <Select
                    aria-label="菜单栏用量显示方式"
                    className="w-36 shrink-0"
                    isDisabled={trayDisabled}
                    value={prefs?.trayUsageMode ?? 'both'}
                    variant="primary"
                    onChange={(value) => {
                      if (value === 'both' || value === 'tokens' || value === 'cost') {
                        void updateTray({ trayUsageMode: value });
                      }
                    }}
                  >
                    <Select.Trigger className="!h-8 !min-h-8">
                      <Select.Value>{({ selectedText }) => selectedText}</Select.Value>
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox aria-label="菜单栏用量显示方式列表">
                        <ListBox.Item id="both" textValue="Token 和金额">Token 和金额<ListBox.ItemIndicator /></ListBox.Item>
                        <ListBox.Item id="tokens" textValue="仅 Token">仅 Token<ListBox.ItemIndicator /></ListBox.Item>
                        <ListBox.Item id="cost" textValue="仅金额">仅金额<ListBox.ItemIndicator /></ListBox.Item>
                      </ListBox>
                    </Select.Popover>
                  </Select>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm text-muted">菜单栏上下顺序</span>
                  <Select
                    aria-label="菜单栏上下顺序"
                    className="w-36 shrink-0"
                    isDisabled={trayDisabled}
                    value={prefs?.trayUsageStyle ?? 'stacked'}
                    variant="primary"
                    onChange={(value) => {
                      if (value === 'stacked' || value === 'compact') {
                        void updateTray({ trayUsageStyle: value });
                      }
                    }}
                  >
                    <Select.Trigger className="!h-8 !min-h-8">
                      <Select.Value>{({ selectedText }) => selectedText}</Select.Value>
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox aria-label="菜单栏上下顺序列表">
                        <ListBox.Item id="stacked" textValue="费用在上">费用在上<ListBox.ItemIndicator /></ListBox.Item>
                        <ListBox.Item id="compact" textValue="Token 在上">Token 在上<ListBox.ItemIndicator /></ListBox.Item>
                      </ListBox>
                    </Select.Popover>
                  </Select>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm text-muted">中文单位（万/亿）</span>
                  <Switch
                    aria-label="中文单位（万/亿）"
                    id="desktop-tray-chinese-units"
                    isDisabled={trayDisabled}
                    isSelected={prefs?.trayUsageChineseUnits ?? false}
                    size="sm"
                    onChange={(value) => {
                      void updateTray({ trayUsageChineseUnits: value });
                    }}
                  >
                    <Switch.Content>
                      <Switch.Control className="ring-1 ring-inset ring-border/70">
                        <Switch.Thumb />
                      </Switch.Control>
                    </Switch.Content>
                  </Switch>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </Surface>
  );
}
