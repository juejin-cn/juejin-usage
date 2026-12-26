import { TauriPetSettings } from './TauriPetSettings';
import { TauriWidgetSettings } from './TauriWidgetSettings';
import { getTauriDesktopBridge } from '@/lib/tauri-desktop';
import { TauriAppSettings } from './TauriAppSettings';
import { TauriUpdateSettings } from './TauriUpdateStatus';
import { SettingsInfoRow as InfoRow } from './SettingsInfoRow';
import { SUBSCRIPTION_CARD_CHANNELS } from '@juejin-opensource/jusage-core/subscription/shared/subscription-channels';
import { useSubscriptionChannelVisibility } from '@/hooks/useSubscriptionChannelVisibility';
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  Checkbox,
  Description,
  Input,
  Label,
  Modal,
  Surface,
  Tabs,
  TextField,
  Toast,
  ToastQueue,
} from '@heroui/react';
import {
  fetchConfig,
  getApiBearer,
  hasConfiguredApiBearer,
  isCliBackend,
  saveConfig,
  setApiBearer,
  type TudConfigView,
} from '@/lib/api';
import { TALLY_LOCAL_ONLY } from '@/lib/tally-mode';
import { WebDavSyncSettings } from '@/components/WebDavSyncSettings';
import { openJuejinLogin } from '@/lib/juejin-client-link';
import { AboutContent } from '@/components/AboutContent';
import { CurrencySettings } from '@/components/CurrencySettings';
import { DataCalibrateSection } from '@/components/DataCalibrateSection';
import { JuejinLoginConsentModal } from '@/components/JuejinLoginConsentModal';
import { StatusBanner } from '@/components/StatusBanner';
import {
  dispatchJuejinLinkChanged,
  type SettingsTabId,
} from '@/lib/shell-events';

import {
  ArrowsRotateRight,
  CircleInfo,
  CreditCard,
  Gear,
  Heart,
  LayoutCells,
} from '@gravity-ui/icons';
import { cn } from '@/lib/utils';

const TAB_ITEMS: {
  id: SettingsTabId;
  label: string;
  description: string;
}[] = [
  {
    id: 'sync',
    label: TALLY_LOCAL_ONLY ? 'WebDAV 同步' : '云端同步',
    description: TALLY_LOCAL_ONLY
      ? '通过私有 WebDAV 服务器按设备分片同步多机用量'
      : '管理掘金账号关联、云端上报与本地数据校准',
  },
  { id: 'subscription', label: '订阅卡片', description: '选择概览页中展示的订阅额度渠道' },
  { id: 'pet', label: '桌面宠物', description: '自定义桌面宠物形象、移动频率与同步反馈' },
  { id: 'widgets', label: '桌面卡片', description: '在桌面常驻展示 Token 用量、趋势与热力图小组件' },
  { id: 'app', label: '应用偏好', description: '管理开机启动、菜单栏显示、版本更新与设备信息' },
  { id: 'about', label: '关于', description: '当前客户端版本与开源项目说明' },
];

function SettingsTabIcon({ id }: { id: SettingsTabId }) {
  switch (id) {
    case 'sync':
      return <ArrowsRotateRight className="size-4 shrink-0" aria-hidden="true" />;
    case 'subscription':
      return <CreditCard className="size-4 shrink-0" aria-hidden="true" />;
    case 'pet':
      return <Heart className="size-4 shrink-0" aria-hidden="true" />;
    case 'widgets':
      return <LayoutCells className="size-4 shrink-0" aria-hidden="true" />;
    case 'app':
      return <Gear className="size-4 shrink-0" aria-hidden="true" />;
    case 'about':
      return <CircleInfo className="size-4 shrink-0" aria-hidden="true" />;
  }
}

/** Panels fill the fixed dialog body; only their content scrolls. */
const SETTINGS_SCROLL_PANEL =
  'min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] p-0 text-left';
const SETTINGS_FIXED_FOOTER_PANEL =
  'flex min-h-0 flex-1 flex-col overflow-hidden p-0 text-left';

export function SettingsPanel({
  activeTab,
  onTabChange,
  layout = 'modal',
}: {
  activeTab?: SettingsTabId;
  onTabChange?: (tab: SettingsTabId) => void;
  layout?: 'modal' | 'page';
} = {}) {
  const cliMode = isCliBackend();
  const [toastQueue] = useState(
    () => new ToastQueue({ maxVisibleToasts: 1 }),
  );
  const [uncontrolledTab, setUncontrolledTab] = useState<SettingsTabId>('sync');
  const tab = activeTab ?? uncontrolledTab;
  const setTab = onTabChange ?? setUncontrolledTab;

  const visibleTabs = TAB_ITEMS.filter(
    (item) =>
      (cliMode || item.id !== 'subscription') &&
      ((item.id !== 'pet' && item.id !== 'widgets') || getTauriDesktopBridge()),
  );

  // Web dashboard has no pet/widgets tabs — fall back if a desktop-only tab is requested.
  const resolvedTab: SettingsTabId =
    ((tab === 'pet' || tab === 'widgets') && !getTauriDesktopBridge()) ||
    (tab === 'subscription' && !cliMode)
      ? 'sync'
      : tab;

  const activeMeta =
    visibleTabs.find((item) => item.id === resolvedTab) ?? visibleTabs[0]!;

  const renderTabContent = () => {
    switch (resolvedTab) {
      case 'sync':
        return cliMode ? (
          TALLY_LOCAL_ONLY ? (
            <WebDavSyncSettings
              onNotify={(toast) => toastQueue.add(toast)}
              onSaved={() =>
                toastQueue.add({
                  description: '已保存至本机配置文件',
                  title: 'WebDAV 配置已保存',
                  variant: 'success',
                })
              }
            />
          ) : (
            <CliSyncSettings
              onNotify={(toast) => toastQueue.add(toast)}
              onSaved={() =>
                toastQueue.add({
                  description: '写入本机 CLI 配置',
                  title: '已保存',
                  variant: 'success',
                })
              }
            />
          )
        ) : (
          <ServerAuthSettingsPanel
            onLoggedOut={() =>
              toastQueue.add({
                title: '已退出登录',
                variant: 'success',
              })
            }
            onSaved={() =>
              toastQueue.add({
                description: '返回用量页即可拉取对应数据',
                title: '已保存',
                variant: 'success',
              })
            }
          />
        );
      case 'subscription':
        return cliMode ? <SubscriptionChannelSettings /> : null;
      case 'pet':
        return <TauriPetSettings />;
      case 'widgets':
        return <TauriWidgetSettings />;
      case 'app':
        return (
          <div className="flex flex-col gap-3">
            <CurrencySettings />
            <TauriAppSettings />
            <TauriUpdateSettings />
            <AppSettingsPanel />
          </div>
        );
      case 'about':
        return <AboutContent />;
    }
  };

  if (layout === 'page') {
    return (
      <div className="w-full min-w-0">
        <Toast.Provider placement="top end" queue={toastQueue} />

        {/* Compact mobile tab strip */}
        <div className="mb-4 md:hidden">
          <Tabs
            className="w-full"
            selectedKey={resolvedTab}
            onSelectionChange={(key) => setTab(String(key) as SettingsTabId)}
          >
            <Tabs.ListContainer className="w-fit max-w-full overflow-x-auto">
              <Tabs.List aria-label="设置分类" className="w-fit">
                {visibleTabs.map((item) => (
                  <Tabs.Tab
                    className="h-7 w-fit px-3 text-xs font-normal aria-selected:text-accent-foreground"
                    id={item.id}
                    key={item.id}
                  >
                    {item.label}
                    <Tabs.Indicator className="bg-accent" />
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
        </div>

        <div className="grid min-w-0 grid-cols-1 items-start gap-4 font-sans md:grid-cols-[200px_minmax(0,1fr)]">
          {/* Desktop vertical navigation card */}
          <Card className="hidden rounded-2xl p-2.5 shadow-surface md:block">
            <nav aria-label="设置分类" className="flex flex-col gap-1">
              {visibleTabs.map((item) => {
                const selected = item.id === resolvedTab;
                return (
                  <button
                    key={item.id}
                    aria-current={selected ? 'page' : undefined}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition-colors',
                      selected
                        ? 'bg-accent/10 text-accent'
                        : 'text-muted hover:bg-surface-secondary hover:text-foreground',
                    )}
                    type="button"
                    onClick={() => setTab(item.id)}
                  >
                    <SettingsTabIcon id={item.id} />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </Card>

          {/* Main settings card — same p-2.5 padding as left nav card, no divider lines */}
          <Card className="min-w-0 rounded-2xl p-2.5 shadow-surface">
            <Card.Header className="px-1.5 pt-1 pb-3">
              <Card.Title className="text-base">{activeMeta.label}</Card.Title>
              <Card.Description className="mt-1 text-sm">
                {activeMeta.description}
              </Card.Description>
            </Card.Header>
            <Card.Content className="p-0 text-left text-sm">
              <div key={resolvedTab} className="panel-fade-in">
                {renderTabContent()}
              </div>
            </Card.Content>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <Toast.Provider placement="top end" queue={toastQueue} />
      <Tabs
        className="flex min-h-0 w-full flex-1 flex-col text-center"
        selectedKey={resolvedTab}
        onSelectionChange={(key) => setTab(String(key) as SettingsTabId)}
      >
        <Tabs.ListContainer className="w-fit shrink-0">
          <Tabs.List aria-label="设置分类" className="w-fit">
            {visibleTabs.map((item) => (
              <Tabs.Tab
                className="h-6 w-fit px-3 text-xs font-normal aria-selected:text-accent-foreground"
                id={item.id}
                key={item.id}
              >
                {item.label}
                <Tabs.Indicator className="bg-accent" />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>

        <Tabs.Panel className={`${SETTINGS_FIXED_FOOTER_PANEL} font-normal`} id="sync">
          {resolvedTab === 'sync' && renderTabContent()}
        </Tabs.Panel>
        {cliMode ? (
          <Tabs.Panel className={SETTINGS_SCROLL_PANEL} id="subscription">
            {resolvedTab === 'subscription' && <SubscriptionChannelSettings />}
          </Tabs.Panel>
        ) : null}
        <Tabs.Panel className={SETTINGS_SCROLL_PANEL} id="pet">{resolvedTab === 'pet' && <TauriPetSettings />}</Tabs.Panel>
        <Tabs.Panel className={SETTINGS_SCROLL_PANEL} id="app">
          {resolvedTab === 'app' && <div className="flex flex-col gap-5"><CurrencySettings /><TauriAppSettings /><TauriUpdateSettings /><AppSettingsPanel /></div>}
        </Tabs.Panel>
        <Tabs.Panel className={SETTINGS_SCROLL_PANEL} id="about">
          {resolvedTab === 'about' && <AboutContent />}
        </Tabs.Panel>
      </Tabs>
    </div>
  );
}

function SettingsLoading() {
  return (
    <div role="status" aria-label="正在加载配置" className="space-y-4 motion-safe:animate-pulse">
      <div className="h-4 w-24 rounded bg-surface-secondary" />
      <div className="h-9 w-full rounded-md bg-surface-secondary" />
      <div className="h-4 w-2/3 rounded bg-surface-secondary" />
    </div>
  );
}

function CliSyncSettings({
  onSaved,
  onNotify,
}: {
  onSaved: () => void;
  onNotify: (toast: {
    title: string;
    description?: string;
    variant: 'success' | 'danger';
  }) => void;
}) {
  const [config, setConfig] = useState<TudConfigView | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchConfig();
      setConfig(data);
      setEnabled(data.juejin.enabled);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载配置失败');
      setConfig(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onEnabledChange = async (next: boolean) => {
    const prev = enabled;
    setEnabled(next);
    setSaving(true);
    setError(null);
    try {
      const saved = await saveConfig({ juejin: { enabled: next } });
      setConfig(saved);
      onSaved();
    } catch (e) {
      setEnabled(prev);
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const onConfirmLogout = async () => {
    setSaving(true);
    setError(null);
    try {
      const saved = await saveConfig({
        juejin: {
          token: null,
          originUserId: null,
          userName: null,
          avatarLarge: null,
        },
      });
      setConfig(saved);
      setConfirmLogoutOpen(false);
      dispatchJuejinLinkChanged();
      onNotify({
        title: '已退出登录',
        variant: 'success',
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : '退出失败');
      setConfirmLogoutOpen(false);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <SettingsLoading />;
  }

  const stripQuotes = (value: string) =>
    value.replace(/^['"]+|['"]+$/g, '').trim();
  const userId = config?.juejin.userId ?? null;
  const originUserId = stripQuotes(config?.juejin.originUserId?.trim() || '');
  const userName = config?.juejin.userName?.trim() || '';
  const avatarLarge = config?.juejin.avatarLarge?.trim() || '';
  const hasToken = config?.juejin.hasToken ?? false;
  // Prefer originUserId; legacy plain token (non-jau) can still show as fallback.
  const linkedPlain =
    userId && !userId.startsWith('jau.') ? stripQuotes(userId) : '';
  const displayUserId = originUserId || linkedPlain || null;

  const handleJuejinLogin = () => {
    void openJuejinLogin().then((result) => {
      if (result.ok) return;
      onNotify({
        title: '无法打开掘金登录页',
        description: result.message ?? '请稍后重试',
        variant: 'danger',
      });
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {error && <StatusBanner tone="error" title={error} />}
      <div className="min-h-0 flex-1 space-y-4">
      <Surface className="rounded-xl p-4" variant="secondary">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-sm font-medium text-foreground">自动上报云端</h3>
            <p className="mt-1 text-xs text-muted">
              {config?.readOnly ? '观察模式下请在桌面端修改设置' : '本地统计完成后自动同步用量至掘金云端'}
            </p>
          </div>
          <Checkbox
            id="cli-juejin-enabled"
            isDisabled={saving || config?.readOnly}
            isSelected={enabled}
            onChange={(checked) => {
              void onEnabledChange(checked);
            }}
          >
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              启用
            </Checkbox.Content>
          </Checkbox>
        </div>

        <div className="mt-4 flex items-start justify-between gap-4 text-sm">
          <div>
            <p className="text-foreground">关联账号</p>
            <p className="mt-1 text-xs text-muted">用于识别云端用量归属</p>
          </div>
          {userId ? (
            <div className="flex min-w-0 items-center gap-2.5">
              {avatarLarge ? (
                <img
                  alt={userName || '用户头像'}
                  className="size-8 shrink-0 rounded-full object-cover"
                  referrerPolicy="no-referrer"
                  src={avatarLarge}
                  title={userName || undefined}
                />
              ) : (
                <span
                  aria-hidden="true"
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent/15 text-[13px] text-accent"
                  title={userName || undefined}
                >
                  {(userName || userId).slice(0, 1)}
                </span>
              )}
              <div className="min-w-0 text-right">
                <p
                  className="truncate text-foreground"
                  title={userName || undefined}
                >
                  {userName || '已关联'}
                </p>
                <p
                  className="break-all font-mono text-xs text-muted"
                  title={
                    displayUserId
                      ? undefined
                      : '缺少 originUserId，请重新掘金登录关联'
                  }
                >
                  {displayUserId ?? '缺少用户 ID（请重新登录关联）'}
                </p>
              </div>
            </div>
          ) : (
            <span className="text-muted">未关联</span>
          )}
        </div>

        {enabled && !userId && (
          <p className="mt-3 text-xs text-amber-600 dark:text-amber-400">
            {hasToken
              ? '尚未通过掘金登录关联账号；关联前不会上报。'
              : '已开启同步但未关联用户 ID，上报将跳过。'}
          </p>
        )}
      </Surface>

      {!config?.readOnly && (
        <DataCalibrateSection linked={Boolean(userId)} onNotify={onNotify} />
      )}
      </div>

      <div className="mt-auto flex shrink-0 justify-end gap-2">
        {userId ? (
          <Button
            isDisabled={saving || config?.readOnly}
            onPress={() => setConfirmLogoutOpen(true)}
            variant="danger"
          >
            退出登录
          </Button>
        ) : (
          <Button
            isDisabled={saving || config?.readOnly}
            onPress={() => setConsentOpen(true)}
            variant="primary"
          >
            掘金登录
          </Button>
        )}
      </div>

      <JuejinLoginConsentModal
        isOpen={consentOpen}
        onConfirm={handleJuejinLogin}
        onOpenChange={setConsentOpen}
      />

      <Modal.Backdrop
        isOpen={confirmLogoutOpen}
        onOpenChange={setConfirmLogoutOpen}
        variant="opaque"
      >
        <Modal.Container size="sm">
          <Modal.Dialog>
            <Modal.CloseTrigger aria-label="关闭" />
            <Modal.Header>
              <Modal.Heading>退出登录</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="text-sm text-muted">
              确认清除本机保存的用户 ID？清除后需重新通过掘金登录关联。
            </Modal.Body>
            <Modal.Footer className="gap-2">
              <Button slot="close" variant="tertiary">
                取消
              </Button>
              <Button
                isDisabled={saving}
                onPress={() => {
                  void onConfirmLogout();
                }}
                variant="danger"
              >
                确认退出
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </div>
  );
}

function AppSettingsPanel() {
  const [config, setConfig] = useState<TudConfigView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchConfig()
      .then((data) => {
        if (!cancelled) {
          setConfig(data);
          setError(null);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : '加载配置失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return <SettingsLoading />;
  }

  if (error) {
    return <StatusBanner tone="error" title={error} />;
  }

  if (!config) {
    return (
      <p className="text-sm text-muted">
        当前为 Web 模式，设备信息仅在本机 CLI / 桌面端可见。
      </p>
    );
  }

  const deviceInfo = (
    <div className="flex flex-col gap-2 text-sm">
      <InfoRow label="设备 ID" value={config.deviceId} />
      <InfoRow
        label="上报起点"
        value={config.statsSince.slice(0, 19).replace('T', ' ')}
      />
      <InfoRow
        label="上次同步"
        value={config.lastSyncAt ? new Date(config.lastSyncAt).toLocaleString() : '从未'}
      />
      <InfoRow
        label="上次上报"
        value={config.lastUploadAt ? new Date(config.lastUploadAt).toLocaleString() : '从未'}
      />
    </div>
  );

  return (
    <Surface className="rounded-xl p-4" variant="secondary">
      <h3 className="mb-3 text-sm font-medium text-foreground">设备信息</h3>
      {deviceInfo}
    </Surface>
  );
}

function readStoredApiBearer(): boolean {
  try {
    return Boolean(localStorage.getItem('tud.apiBearer')?.trim());
  } catch {
    return false;
  }
}

function ServerAuthSettingsPanel({
  onLoggedOut,
  onSaved,
}: {
  onLoggedOut: () => void;
  onSaved: () => void;
}) {
  const [token, setToken] = useState('');
  const [hasToken, setHasToken] = useState(false);
  const [hasStoredToken, setHasStoredToken] = useState(false);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setHasToken(hasConfiguredApiBearer());
    setHasStoredToken(readStoredApiBearer());
    setToken('');
  }, []);

  const refreshAuthState = () => {
    setHasToken(hasConfiguredApiBearer());
    setHasStoredToken(readStoredApiBearer());
    setToken('');
  };

  const onSave = () => {
    setSaving(true);
    setError(null);
    try {
      setApiBearer(token.trim() || null);
      refreshAuthState();
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const onConfirmLogout = () => {
    setError(null);
    try {
      setApiBearer(null);
      refreshAuthState();
      setConfirmLogoutOpen(false);
      onLoggedOut();
    } catch (e) {
      setError(e instanceof Error ? e.message : '退出失败');
      setConfirmLogoutOpen(false);
    }
  };

  const envFallback = Boolean(import.meta.env.VITE_API_BEARER?.trim());
  const showEnvHint = envFallback && !hasStoredToken;

  return (
    <div className="flex h-full flex-col gap-4 overflow-hidden">
      {error && <StatusBanner tone="error" title={error} />}
      <p className="text-sm text-muted">
        Web 侧由本机 CLI 上报。业务请求通过 header `x-user-id` 标识账号（`jau.`
        加密 token）；页面会先调 `tud-session`，成功后再拉用量。过渡期也可手动粘贴
        `jau.` token。
      </p>
      <TextField fullWidth name="bearerToken" type="password">
        <Label>加密用户 ID</Label>
        <Input
          fullWidth
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={
            hasToken ? '已配置（留空并保存可清除）' : 'jau.…'
          }
        />
        <Description>
          {showEnvHint
            ? `当前使用开发环境默认身份（${maskToken(getApiBearer() ?? '')}）。保存后将覆盖。`
            : '保存后页面将按此加密身份拉取对应账号数据。'}
        </Description>
      </TextField>

      {!hasToken && !token.trim() && !envFallback && (
        <StatusBanner
          tone="info"
          title="未配置加密用户 ID"
          description="个人用量接口暂时无法定位账号。"
        />
      )}

      <div className="mt-auto flex justify-end gap-2">
        {hasStoredToken && (
          <Button
            isDisabled={saving}
            onPress={() => setConfirmLogoutOpen(true)}
            variant="danger"
          >
            退出登录
          </Button>
        )}
        <Button isDisabled={saving} onPress={onSave} variant="primary">
          {saving ? '保存中…' : '保存设置'}
        </Button>
      </div>

      <Modal.Backdrop
        isOpen={confirmLogoutOpen}
        onOpenChange={setConfirmLogoutOpen}
        variant="opaque"
      >
        <Modal.Container size="sm">
          <Modal.Dialog>
            <Modal.CloseTrigger aria-label="关闭" />
            <Modal.Header>
              <Modal.Heading>退出登录</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="text-sm text-muted">
              确认清除本机保存的用户 ID？清除后需重新填写或通过掘金登录关联。
            </Modal.Body>
            <Modal.Footer className="gap-2">
              <Button slot="close" variant="tertiary">
                取消
              </Button>
              <Button onPress={onConfirmLogout} variant="danger">
                确认退出
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </div>
  );
}

function maskToken(token: string): string {
  if (token.length <= 8) return '***';
  return `${token.slice(0, 8)}…`;
}

/** Toggle which auto-detected subscription channels may appear on the dashboard. */
function SubscriptionChannelSettings() {
  const { isEnabled, setChannelEnabled, setAllEnabled } =
    useSubscriptionChannelVisibility();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <Description className="max-w-lg text-xs leading-relaxed">
          控制用量页展示哪些订阅渠道。默认全部开启；本机未登录或未识别到额度时会自动隐藏。Trae 国内版与国际版分别读取对应客户端的本机登录态。
        </Description>
        <div className="flex shrink-0 items-center gap-2">
          <Button size="sm" variant="outline" onPress={() => setAllEnabled(true)}>
            全部开启
          </Button>
          <Button size="sm" variant="tertiary" onPress={() => setAllEnabled(false)}>
            全部关闭
          </Button>
        </div>
      </div>

      <Surface className="rounded-xl p-4" variant="secondary">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {SUBSCRIPTION_CARD_CHANNELS.map((channel) => (
            <Checkbox
              id={`subscription-channel-${channel.id}`}
              isSelected={isEnabled(channel.id)}
              key={channel.id}
              onChange={(checked) => {
                setChannelEnabled(channel.id, checked);
              }}
            >
              <Checkbox.Content>
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                {channel.label}
              </Checkbox.Content>
            </Checkbox>
          ))}
        </div>
      </Surface>
    </div>
  );
}
