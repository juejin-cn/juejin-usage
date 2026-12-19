/**
 * Live progress for the current sync round.
 *
 * The sync runner is the only writer. `local-api` exposes a snapshot through
 * `GET /functions/tud-sync-progress`, so desktop / CLI loading screens can
 * tell the user which phase is running and which channel is being scanned
 * instead of showing an unexplained skeleton or blank window.
 */
export type SyncProgressPhase =
  | 'idle'
  | 'initializing'
  | 'scanning'
  | 'saving'
  | 'uploading';

export interface SyncProgressSnapshot {
  active: boolean;
  phase: SyncProgressPhase;
  /** Runner reason: `startup` | `poll` | `manual` | `notify.signal` | `ensure`. */
  reason: string | null;
  /** Canonical channel id currently being scanned, if any. */
  source: string | null;
  /** Channels finished in this round before the current one (0-based). */
  completedSources: number;
  /** Channels planned for this round; 0 until the round knows them. */
  totalSources: number;
  startedAt: string | null;
  updatedAt: string | null;
}

export const IDLE_SYNC_PROGRESS: SyncProgressSnapshot = Object.freeze({
  active: false,
  phase: 'idle',
  reason: null,
  source: null,
  completedSources: 0,
  totalSources: 0,
  startedAt: null,
  updatedAt: null,
});

export type SyncProgressListener = (snapshot: SyncProgressSnapshot) => void;

export class SyncProgressTracker {
  private state: SyncProgressSnapshot = IDLE_SYNC_PROGRESS;
  private readonly listeners = new Set<SyncProgressListener>();

  snapshot(): SyncProgressSnapshot {
    return this.state;
  }

  subscribe(listener: SyncProgressListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** A round started (config + cursors are being prepared). */
  begin(reason: string): void {
    const now = new Date().toISOString();
    this.update({
      active: true,
      phase: 'initializing',
      reason,
      source: null,
      completedSources: 0,
      totalSources: 0,
      startedAt: now,
      updatedAt: now,
    });
  }

  /** Round entered a non-scanning phase (`saving` / `uploading`). */
  setPhase(phase: SyncProgressPhase): void {
    if (!this.state.active) return;
    this.update({
      ...this.state,
      phase,
      // A finished scan no longer has a "current" channel.
      source: phase === 'scanning' ? this.state.source : null,
      updatedAt: new Date().toISOString(),
    });
  }

  /** One channel began parsing; `index` is 0-based within `total`. */
  sourceStart(source: string, index: number, total: number): void {
    const now = new Date().toISOString();
    this.update({
      active: true,
      phase: 'scanning',
      reason: this.state.reason,
      source,
      completedSources: index,
      totalSources: total,
      startedAt: this.state.startedAt ?? now,
      updatedAt: now,
    });
  }

  /** Round finished (successfully or not). */
  finish(): void {
    if (!this.state.active) return;
    this.update({
      ...IDLE_SYNC_PROGRESS,
      updatedAt: new Date().toISOString(),
    });
  }

  private update(next: SyncProgressSnapshot): void {
    this.state = next;
    for (const listener of this.listeners) {
      try {
        listener(next);
      } catch {
        // Progress is best-effort; a broken listener must not abort sync.
      }
    }
  }
}
