import { useEffect, useState } from 'react';
import {
  fetchSyncProgress,
  isCliBackend,
  type SyncProgressSnapshot,
} from '@/lib/api';
import {
  getTauriDesktopBridge,
  type TauriRuntimeSnapshot,
} from '@/lib/tauri-desktop';
import {
  describeBootStatus,
  type BootStatusText,
} from '@/lib/boot-status';

/** Foreground poll interval while the first screen is still loading. */
export const SYNC_PROGRESS_POLL_MS = 600;

/**
 * Live loading status for the dashboard first screen.
 *
 * Polls the local API's sync-round progress and tracks the Tauri sidecar
 * phase while `active`. Both are best-effort: failures leave the generic
 * loading caption in place and never delay the fast path.
 */
export function useSyncProgress(active: boolean): {
  status: BootStatusText;
  progress: SyncProgressSnapshot | null;
  runtimePhase: TauriRuntimeSnapshot['phase'] | null;
} {
  const [progress, setProgress] = useState<SyncProgressSnapshot | null>(null);
  const [runtimePhase, setRuntimePhase] = useState<TauriRuntimeSnapshot['phase'] | null>(null);

  useEffect(() => {
    const bridge = getTauriDesktopBridge();
    if (!bridge) return;
    let disposed = false;
    let received = false;
    const apply = (phase: TauriRuntimeSnapshot['phase']) => {
      received = true;
      if (!disposed) setRuntimePhase(phase);
    };
    const stop = bridge.onRuntimeStatus((next) => apply(next.phase));
    void bridge
      .getRuntimeStatus()
      .then((next) => {
        if (!disposed && !received) setRuntimePhase(next.phase);
      })
      .catch(() => {});
    return () => {
      disposed = true;
      stop();
    };
  }, []);

  useEffect(() => {
    if (!active || !isCliBackend()) return;
    let cancelled = false;
    let inFlight = false;
    let timer: number | undefined;
    setProgress(null);
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await fetchSyncProgress();
        if (!cancelled) setProgress(next);
      } catch {
        // Progress is best-effort; keep the generic loading caption.
      } finally {
        inFlight = false;
      }
    };
    void poll();
    timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void poll();
    }, SYNC_PROGRESS_POLL_MS);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [active]);

  return {
    status: describeBootStatus(active ? progress : null, runtimePhase),
    progress: active ? progress : null,
    runtimePhase,
  };
}
