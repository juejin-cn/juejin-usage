import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Checkbox,
  Description,
  Input,
  Label,
  Surface,
  TextField,
} from '@heroui/react';
import { StatusBanner } from '@/components/StatusBanner';
import { SettingsInfoRow as InfoRow } from '@/components/SettingsInfoRow';
import { dispatchDataSynced } from '@/lib/shell-events';
import {
  fetchWebDavConfig,
  saveWebDavConfig,
  testWebDavConfig,
  triggerWebDavSync,
  type WebDavConfigView,
  type WebDavTestResult,
} from '@/lib/webdav-api';

export function WebDavSyncSettings({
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
  const [config, setConfig] = useState<WebDavConfigView | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<WebDavTestResult | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [autoSync, setAutoSync] = useState(true);
  const [url, setUrl] = useState('');
  const [remotePath, setRemotePath] = useState('tally-usage');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [intervalMinutes, setIntervalMinutes] = useState('10');

  const applyView = useCallback((view: WebDavConfigView) => {
    setConfig(view);
    setEnabled(view.enabled);
    setAutoSync(view.autoSync);
    setUrl(view.url);
    setRemotePath(view.remotePath || 'tally-usage');
    setUsername(view.username);
    setPassword('');
    setDeviceName(view.deviceName);
    setIntervalMinutes(String(view.intervalMinutes));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const view = await fetchWebDavConfig();
      applyView(view);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载 WebDAV 配置失败');
    } finally {
      setLoading(false);
    }
  }, [applyView]);

  useEffect(() => {
    void load();
  }, [load]);

  const buildPayload = () => {
    const parsedInterval = Number.parseInt(intervalMinutes, 10);
    return {
      enabled,
      autoSync,
      url: url.trim(),
      remotePath: remotePath.trim(),
      username: username.trim(),
      ...(password.length > 0 ? { password } : {}),
      deviceName: deviceName.trim(),
      intervalMinutes:
        Number.isFinite(parsedInterval) && parsedInterval >= 1
          ? Math.min(1440, parsedInterval)
          : 10,
    };
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const saved = await saveWebDavConfig(buildPayload());
      applyView(saved);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存 WebDAV 配置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const result = await testWebDavConfig(buildPayload());
      setTestResult(result);
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '测试连接失败',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    setError(null);
    try {
      // Save any pending form edits before syncing so manual sync uses current values.
      const saved = await saveWebDavConfig({ ...buildPayload(), enabled: true });
      applyView(saved);
      const result = await triggerWebDavSync(true);
      if (!result.ok) {
        const message = result.error || result.reason || 'WebDAV 同步失败';
        setError(message);
        onNotify({ title: 'WebDAV 同步失败', description: message, variant: 'danger' });
      } else {
        const refreshed = await fetchWebDavConfig();
        applyView(refreshed);
        if (result.remoteChanged) {
          dispatchDataSynced();
        }
        onNotify({
          title: 'WebDAV 同步完成',
          description: `上传 ${result.pushedMonths.length} 个月分片，拉取 ${result.pulledMonths.length} 个远端分片（共 ${result.remoteDevices.length} 台其他设备）`,
          variant: 'success',
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'WebDAV 同步失败';
      setError(message);
      onNotify({ title: 'WebDAV 同步失败', description: message, variant: 'danger' });
    } finally {
      setSyncing(false);
    }
  };

  if (loading) {
    return (
      <div role="status" aria-label="正在加载 WebDAV 配置" className="space-y-4 motion-safe:animate-pulse">
        <div className="h-4 w-28 rounded bg-surface-secondary" />
        <div className="h-9 w-full rounded-md bg-surface-secondary" />
        <div className="h-9 w-full rounded-md bg-surface-secondary" />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {error && <StatusBanner tone="error" title={error} />}
      {testResult && (
        <StatusBanner
          tone={testResult.ok ? 'success' : 'error'}
          title={testResult.message}
        />
      )}

      <Surface className="space-y-4 rounded-xl p-4" variant="secondary">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-sm font-medium text-foreground">启用 WebDAV 多端同步</h3>
            <p className="mt-1 text-xs text-muted">
              按设备 ID 分目录上传每月用量分片，自动拉取并汇总其他设备数据，绝不互相覆盖。
            </p>
          </div>
          <Checkbox
            id="webdav-enabled"
            isDisabled={saving || syncing}
            isSelected={enabled}
            onChange={setEnabled}
          >
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              启用
            </Checkbox.Content>
          </Checkbox>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField className="sm:col-span-2" value={url} onChange={setUrl}>
            <Label className="text-xs text-muted">WebDAV 服务器地址</Label>
            <Input
              placeholder="例如：https://dav.jianguoyun.com/dav/"
              type="url"
            />
            <Description className="text-[11px] text-muted">
              兼容坚果云、Nextcloud、Alist / OpenList、群晖 NAS 等标准 WebDAV 服务
            </Description>
          </TextField>

          <TextField value={remotePath} onChange={setRemotePath}>
            <Label className="text-xs text-muted">远端目录</Label>
            <Input placeholder="tally-usage" />
          </TextField>

          <TextField value={deviceName} onChange={setDeviceName}>
            <Label className="text-xs text-muted">本机设备名称</Label>
            <Input placeholder={config?.deviceName || '我的电脑'} />
          </TextField>

          <TextField value={username} onChange={setUsername}>
            <Label className="text-xs text-muted">用户名</Label>
            <Input autoComplete="username" placeholder="WebDAV 账号" />
          </TextField>

          <TextField value={password} onChange={setPassword}>
            <Label className="text-xs text-muted">密码 / 应用专用密码</Label>
            <Input
              autoComplete="current-password"
              placeholder={config?.hasPassword ? '已保存（留空则保持不变）' : '请输入密码'}
              type="password"
            />
          </TextField>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <Checkbox
            id="webdav-auto-sync"
            isDisabled={saving || syncing}
            isSelected={autoSync}
            onChange={setAutoSync}
          >
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              本地采集后自动同步
            </Checkbox.Content>
          </Checkbox>

          <div className="flex items-center gap-2">
            <span className="text-xs text-muted">最小同步间隔（分钟）</span>
            <Input
              aria-label="最小同步间隔（分钟）"
              className="w-20"
              max={1440}
              min={1}
              type="number"
              value={intervalMinutes}
              onChange={(e) => setIntervalMinutes(e.target.value)}
            />
          </div>
        </div>
      </Surface>

      <Surface className="space-y-3 rounded-xl p-4" variant="secondary">
        <h3 className="text-sm font-medium text-foreground">同步状态与设备</h3>
        <div className="flex flex-col gap-2 text-sm">
          <InfoRow label="本机设备 ID" value={config?.deviceId ?? '-'} />
          <InfoRow
            label="上次同步时间"
            value={
              config?.lastSyncAt
                ? new Date(config.lastSyncAt).toLocaleString()
                : '从未'
            }
          />
          {config?.lastSyncError ? (
            <InfoRow label="最近错误" value={config.lastSyncError} />
          ) : null}
        </div>

        <div className="pt-1">
          <p className="mb-2 text-xs font-medium text-muted">
            已合并的远端设备（{config?.remoteDevices.length ?? 0}）
          </p>
          {config && config.remoteDevices.length > 0 ? (
            <div className="space-y-1.5">
              {config.remoteDevices.map((device) => (
                <div
                  key={device.deviceId}
                  className="flex items-center justify-between gap-3 rounded-lg bg-surface px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">
                      {device.deviceName || device.hostname || device.deviceId.slice(0, 8)}
                    </p>
                    <p className="truncate font-mono text-[11px] text-muted">
                      {device.deviceId}
                    </p>
                  </div>
                  <div className="shrink-0 text-right text-muted">
                    <p>{device.monthCount} 个月分片</p>
                    <p className="text-[11px]">
                      {device.updatedAt
                        ? new Date(device.updatedAt).toLocaleString()
                        : '未知时间'}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted">
              暂未发现其他设备数据。在其他电脑配置同一个 WebDAV 目录并同步后，数据会自动在此汇总。
            </p>
          )}
        </div>
      </Surface>

      <div className="mt-auto flex shrink-0 flex-wrap justify-end gap-2">
        <Button
          isDisabled={testing || saving || syncing || !url.trim()}
          isPending={testing}
          onPress={() => void handleTest()}
          variant="outline"
        >
          测试连接
        </Button>
        <Button
          isDisabled={saving || syncing}
          isPending={saving}
          onPress={() => void handleSave()}
          variant="secondary"
        >
          保存配置
        </Button>
        <Button
          isDisabled={syncing || saving || !url.trim()}
          isPending={syncing}
          onPress={() => void handleSyncNow()}
          variant="primary"
        >
          立即同步
        </Button>
      </div>
    </div>
  );
}
