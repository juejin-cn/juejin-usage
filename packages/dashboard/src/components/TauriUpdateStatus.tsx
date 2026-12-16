import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Surface } from '@heroui/react';
import { useAppToastQueue } from './AppToastContext';
import { useTauriUpdateStatus } from '@/hooks/useTauriUpdateStatus';
import {
  getTauriLatestUpdateVersion,
  getTauriUpdateStatusMessage,
  resolveTauriUpdateButtonState,
} from '@/lib/tauri-update';
import { cn } from '@/lib/utils';
import { SettingsInfoRow } from './SettingsInfoRow';

export function TauriUpdateSettings() {
  const { bridge, status, error, setError, setStatus } = useTauriUpdateStatus();
  const [installPending, setInstallPending] = useState(false);
  if (!bridge) return null;

  const phase = status?.status ?? 'idle';
  const busy =
    phase === 'checking'
    || phase === 'downloading'
    || phase === 'downloaded'
    || phase === 'installing';
  // Check failures can be retried with the persistent check button.
  const updateAction = phase === 'error'
    ? null
    : resolveTauriUpdateButtonState(status, {
        pendingKind: installPending ? 'install' : null,
      });
  const latestVersion = getTauriLatestUpdateVersion(status);
  const statusMessage = getTauriUpdateStatusMessage(status);
  const errorMessage = error ?? (phase === 'error' ? status?.message : null);

  const check = async () => {
    setError(null);
    try {
      setStatus(await bridge.checkForUpdates());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason || '检查更新失败'));
    }
  };

  const install = async () => {
    setError(null);
    setInstallPending(true);
    try {
      await bridge.installUpdate();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason || '更新并重启失败'));
    } finally {
      setInstallPending(false);
    }
  };

  return (
    <Surface className="rounded-xl p-4" variant="secondary">
      <div className="mb-3 flex items-center justify-between gap-4">
        <h3 className="text-sm font-medium text-foreground">应用更新</h3>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            className="shrink-0 bg-surface"
            isDisabled={!status || phase === 'disabled' || busy || installPending}
            isPending={phase === 'checking'}
            onPress={() => {
              void check();
            }}
            size="sm"
            variant="outline"
          >
            检查更新
          </Button>
          {updateAction ? (
            <Button
              aria-busy={updateAction.loading}
              className={cn(
                'shrink-0 tabular-nums',
                !updateAction.loading && updateAction.request !== null && 'cursor-pointer',
              )}
              isDisabled={!updateAction.loading && updateAction.request === null}
              isPending={updateAction.loading}
              onPress={() => {
                if (updateAction.request === 'install') void install();
                if (updateAction.request === 'check') void check();
              }}
              size="sm"
              variant="primary"
            >
              {updateAction.label}
            </Button>
          ) : null}
        </div>
      </div>
      <div className="flex flex-col gap-2.5">
        <SettingsInfoRow label="当前版本" value={`v${status?.currentVersion ?? '—'}`} />
        {latestVersion ? (
          <SettingsInfoRow label="最新版本" value={`v${latestVersion}`} />
        ) : null}

        {errorMessage ? (
          <Alert status="danger">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>更新失败</Alert.Title>
              <Alert.Description>{errorMessage}</Alert.Description>
            </Alert.Content>
          </Alert>
        ) : null}

        {statusMessage ? (
          <p className="text-xs text-muted">{statusMessage}</p>
        ) : null}
      </div>
    </Surface>
  );
}

/** Match Electron: only show a one-time completion toast, no page-wide banner. */
export function TauriUpdateNotice() {
  const { bridge, status } = useTauriUpdateStatus();
  const queue = useAppToastQueue();
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!status?.completedVersion || !bridge || seen.current === status.completedVersion) return;
    seen.current = status.completedVersion;
    queue.add({
      title: `已更新至 v${status.completedVersion}`,
      description: '新版本已安装完成。',
      variant: 'success',
    });
    void bridge.acknowledgeUpdateCompleted().catch(() => {});
  }, [status?.completedVersion, bridge, queue]);
  return null;
}
