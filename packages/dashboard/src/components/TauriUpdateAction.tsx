import { useEffect, useRef, useState } from 'react';
import { useTauriUpdateStatus } from '@/hooks/useTauriUpdateStatus';
import {
  resolveTauriUpdateButtonState,
  type TauriUpdatePendingKind,
} from '@/lib/tauri-update';
import { cn } from '@/lib/utils';

function UpdateLoadingSpinner({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={cn('size-3 shrink-0 animate-spin', className)}
      fill="none"
      viewBox="0 0 16 16"
    >
      <circle
        className="opacity-30"
        cx="8"
        cy="8"
        r="6"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        className="opacity-95"
        d="M14 8a6 6 0 0 0-6-6"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="2"
      />
    </svg>
  );
}

/** Keep frequent download progress updates local to the toolbar button. */
export function TauriUpdateAction({ className }: { className: string }) {
  const { bridge, status, setStatus } = useTauriUpdateStatus();
  const [pendingKind, setPendingKind] = useState<TauriUpdatePendingKind>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tipOpen, setTipOpen] = useState(false);
  const requestPending = useRef(false);

  useEffect(() => {
    setActionError(null);
  }, [status]);

  const buttonState = resolveTauriUpdateButtonState(status, { pendingKind, actionError });
  if (!bridge || !buttonState) return null;

  const tip = actionError
    ?? status?.message
    ?? (status?.availableVersion ? `更新至 v${status.availableVersion}` : buttonState.label);

  const runAction = async () => {
    const request = buttonState.request;
    if (!request || requestPending.current) return;
    requestPending.current = true;
    setPendingKind(request);
    setActionError(null);
    try {
      if (request === 'install') {
        await bridge.installUpdate();
      } else {
        setStatus(await bridge.checkForUpdates());
      }
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : '更新失败，请重试');
    } finally {
      requestPending.current = false;
      setPendingKind(null);
    }
  };

  const hasDeterminateProgress = buttonState.loading && buttonState.progress !== null;
  const interactive = !buttonState.loading && buttonState.request !== null;

  // Native `title` and HeroUI Tooltip are unreliable on this chrome row;
  // keep a local hover bubble instead (same as Electron).
  return (
    <div
      className="desktop-window-no-drag relative inline-flex"
      onMouseEnter={() => setTipOpen(true)}
      onMouseLeave={() => setTipOpen(false)}
    >
      <button
        aria-busy={buttonState.loading}
        aria-label={tip}
        className={cn(
          className,
          'relative min-w-[92px] justify-center overflow-hidden tabular-nums',
          interactive
            ? 'cursor-pointer'
            : 'cursor-default disabled:opacity-100',
          hasDeterminateProgress
            ? 'bg-[#1e80ff]/55 hover:bg-[#1e80ff]/55 dark:bg-[#4b9cff]/40 dark:hover:bg-[#4b9cff]/40'
            : buttonState.loading
              ? 'bg-[#1e80ff]/90 hover:bg-[#1e80ff]/90 dark:bg-[#4b9cff]/90 dark:hover:bg-[#4b9cff]/90'
              : null,
        )}
        disabled={!interactive}
        onClick={() => {
          void runAction();
        }}
        type="button"
      >
        {hasDeterminateProgress ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 origin-left bg-[#1e80ff] transition-transform duration-200 ease-out dark:bg-[#4b9cff]"
            style={{ transform: `scaleX(${buttonState.progress! / 100})` }}
          />
        ) : null}
        <span className="relative z-10 inline-flex items-center gap-1.5">
          {buttonState.loading ? <UpdateLoadingSpinner /> : null}
          <span>{buttonState.label}</span>
        </span>
      </button>
      {tipOpen ? (
        <div
          className="pointer-events-none absolute left-1/2 top-full z-50 mt-1.5 w-max max-w-64 -translate-x-1/2 rounded-md bg-foreground px-2.5 py-1.5 text-xs leading-snug text-background shadow-md"
          role="tooltip"
        >
          {tip}
        </div>
      ) : null}
    </div>
  );
}
