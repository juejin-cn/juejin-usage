import type { TauriUpdateSnapshot } from './tauri-desktop';

export type TauriUpdatePendingKind = 'install' | 'check' | null;

export interface TauriUpdateButtonState {
  label: string;
  request: 'install' | 'check' | null;
  loading: boolean;
  progress: number | null;
}

export function getTauriDownloadPercent(state: TauriUpdateSnapshot | null): number | null {
  if (state?.status !== 'downloading') return null;
  const total = state.totalBytes;
  const transferred = state.downloadedBytes;
  if (
    total == null
    || !Number.isFinite(total)
    || total <= 0
    || transferred == null
    || !Number.isFinite(transferred)
  ) {
    return null;
  }
  return Math.round(Math.max(0, Math.min(100, transferred / total * 100)));
}

/** Match the Electron toolbar while using Tauri's verified download/check flow. */
export function getTauriUpdateToolbarAction(state: TauriUpdateSnapshot | null): {
  label: string;
  request: 'install' | 'check' | null;
} | null {
  switch (state?.status) {
    case 'available':
      // Tauri has no portable channel; click resumes the native check+download flow.
      return { label: '发现新版本', request: 'check' };
    case 'downloading': {
      const percent = getTauriDownloadPercent(state);
      return { label: percent === null ? '正在下载…' : `下载 ${percent}%`, request: null };
    }
    case 'downloaded':
      return { label: '更新并重启', request: 'install' };
    case 'installing':
      return { label: '正在重启…', request: null };
    case 'error':
      // Recheck and download again after failure, including stale install state.
      return { label: '重试更新', request: 'check' };
    default:
      return null;
  }
}

/**
 * Resolve stable button UI state for the toolbar update action.
 * Keeps in-flight install/check requests in a loading state so transient
 * backend snapshots (e.g. `downloading` emitted before `installing`, or
 * `checking` during a manual retry) never cause label or mount flicker.
 */
export function resolveTauriUpdateButtonState(
  state: TauriUpdateSnapshot | null,
  options: {
    pendingKind?: TauriUpdatePendingKind;
    actionError?: string | null;
  } = {},
): TauriUpdateButtonState | null {
  const { pendingKind = null, actionError = null } = options;

  if (pendingKind === 'install') {
    return { label: '正在重启…', request: null, loading: true, progress: null };
  }

  if (pendingKind === 'check') {
    if (state?.status === 'downloading') {
      const percent = getTauriDownloadPercent(state);
      return {
        label: percent === null ? '正在下载…' : `下载 ${percent}%`,
        request: null,
        loading: true,
        progress: percent,
      };
    }
    if (state?.status === 'downloaded') {
      return { label: '更新并重启', request: 'install', loading: false, progress: null };
    }
    return { label: '正在检查…', request: null, loading: true, progress: null };
  }

  const action = getTauriUpdateToolbarAction(state);
  if (!action) return null;

  if (actionError) {
    return { label: '重试更新', request: 'check', loading: false, progress: null };
  }

  if (state?.status === 'downloading') {
    return {
      label: action.label,
      request: null,
      loading: true,
      progress: getTauriDownloadPercent(state),
    };
  }

  if (state?.status === 'installing') {
    return { label: action.label, request: null, loading: true, progress: null };
  }

  return { label: action.label, request: action.request, loading: false, progress: null };
}

/** Same as Electron: only show the latest-version row while an update is in flight. */
export function getTauriLatestUpdateVersion(state: TauriUpdateSnapshot | null): string | null {
  if (!state || !['available', 'downloading', 'downloaded', 'installing'].includes(state.status)) {
    return null;
  }
  return state.availableVersion || null;
}

/**
 * Settings copy aligned with Electron's updateStatusMessage.
 * Download / restart progress stay on the action button, not in this line.
 */
export function getTauriUpdateStatusMessage(state: TauriUpdateSnapshot | null): string {
  if (!state) return '正在读取更新状态…';
  switch (state.status) {
    case 'disabled':
      return state.message ?? '此安装包未启用自动更新';
    case 'checking':
      return '正在检查新版本…';
    case 'available':
      return state.message ?? '发现新版本';
    case 'downloading':
    case 'downloaded':
    case 'installing':
    case 'notAvailable':
      return '';
    case 'error':
      return '未能完成更新，可稍后重试';
    default:
      return '应用启动后会自动检查更新';
  }
}
