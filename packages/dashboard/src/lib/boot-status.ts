import type { SyncProgressSnapshot } from './api.ts';
import type { TauriRuntimeSnapshot } from './tauri-desktop.ts';
import { sourceLabel } from './tokens.ts';

export type BootStatusPhase =
  | 'runtime-starting'
  | 'runtime-recovering'
  | 'initializing'
  | 'scanning'
  | 'saving'
  | 'uploading'
  | 'loading';

export interface BootStatusText {
  phase: BootStatusPhase;
  title: string;
  /** Secondary progress line, e.g. `第 2 / 9 个应用`. */
  detail: string | null;
}

/**
 * Turn sync progress + native runtime phase into the loading caption shown on
 * the first screen. Pure so the phase rules stay covered without a browser.
 */
export function describeBootStatus(
  progress: SyncProgressSnapshot | null,
  runtimePhase: TauriRuntimeSnapshot['phase'] | null,
): BootStatusText {
  if (runtimePhase === 'starting') {
    return { phase: 'runtime-starting', title: '正在启动本地服务…', detail: null };
  }
  if (runtimePhase === 'recovering') {
    return { phase: 'runtime-recovering', title: '本地服务恢复中…', detail: null };
  }
  if (progress?.active) {
    switch (progress.phase) {
      case 'scanning': {
        if (progress.source) {
          const total = progress.totalSources;
          const current = total > 0 ? Math.min(progress.completedSources + 1, total) : 0;
          return {
            phase: 'scanning',
            title: `正在扫描 ${sourceLabel(progress.source)} 日志…`,
            detail: total > 0 ? `第 ${current} / ${total} 个应用` : null,
          };
        }
        return { phase: 'scanning', title: '正在扫描本地应用日志…', detail: null };
      }
      case 'saving':
        return { phase: 'saving', title: '正在写入本地用量数据…', detail: null };
      case 'uploading':
        return { phase: 'uploading', title: '正在同步到云端…', detail: null };
      case 'initializing':
        return { phase: 'initializing', title: '正在初始化本地数据…', detail: null };
      default:
        break;
    }
  }
  return { phase: 'loading', title: '正在加载用量数据…', detail: null };
}
