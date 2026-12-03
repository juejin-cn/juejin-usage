import { useEffect, useRef, useState } from 'react';

const HISTORY_SIZE = 60;

/**
 * Dev-only zero-React-rerender FPS & frame-drop monitor.
 * Updates DOM text and a tiny canvas directly inside rAF so it does not perturb
 * the frame timings it measures. Toggle with Cmd/Ctrl + Shift + F.
 */
export function FpsMonitorOverlay() {
  if (!import.meta.env.DEV) return null;
  return <FpsMonitorOverlayInner />;
}

function FpsMonitorOverlayInner() {
  const [visible, setVisible] = useState(true);
  const fpsRef = useRef<HTMLSpanElement>(null);
  const maxRef = useRef<HTMLSpanElement>(null);
  const jankRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const statsRef = useRef({ maxMs: 0, jankCount: 0, frames: new Float32Array(HISTORY_SIZE), cursor: 0 });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setVisible((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!visible) return;
    let raf = 0;
    let lastTime = performance.now();
    let sampleStart = lastTime;
    let frameCount = 0;
    const stats = statsRef.current;

    const drawBars = () => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // 16.7ms (60fps) reference guideline
      const refY = h - Math.min(h, (16.7 / 50) * h);
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      ctx.fillRect(0, refY, w, 1);

      const barW = w / HISTORY_SIZE;
      for (let i = 0; i < HISTORY_SIZE; i++) {
        const idx = (stats.cursor + i) % HISTORY_SIZE;
        const ms = stats.frames[idx] ?? 0;
        if (ms <= 0) continue;
        const barH = Math.max(2, Math.min(h, (ms / 50) * h));
        ctx.fillStyle =
          ms > 33.4 ? '#f87171' : ms > 18.5 ? '#fbbf24' : '#34d399';
        ctx.fillRect(i * barW, h - barH, Math.max(1, barW - 0.5), barH);
      }
    };

    const tick = (now: number) => {
      const dt = now - lastTime;
      lastTime = now;

      // Ignore huge pauses from tab backgrounding (> 1000ms)
      if (dt > 0 && dt < 1000) {
        stats.frames[stats.cursor] = dt;
        stats.cursor = (stats.cursor + 1) % HISTORY_SIZE;
        if (dt > stats.maxMs) stats.maxMs = dt;
        if (dt > 33.4) stats.jankCount += 1;
        frameCount += 1;
      }

      if (now - sampleStart >= 200) {
        const fps = Math.round((frameCount * 1000) / (now - sampleStart));
        frameCount = 0;
        sampleStart = now;

        if (fpsRef.current) {
          fpsRef.current.textContent = `${fps} FPS`;
          fpsRef.current.style.color =
            fps >= 55 ? '#34d399' : fps >= 35 ? '#fbbf24' : '#f87171';
        }
        if (maxRef.current) {
          maxRef.current.textContent = `${stats.maxMs.toFixed(1)}ms`;
          maxRef.current.style.color =
            stats.maxMs > 50 ? '#f87171' : stats.maxMs > 24 ? '#fbbf24' : '#e5e7eb';
        }
        if (jankRef.current) {
          jankRef.current.textContent = `${stats.jankCount}`;
          jankRef.current.style.color =
            stats.jankCount > 0 ? '#f87171' : '#9ca3af';
        }
        drawBars();
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [visible]);

  const handleReset = () => {
    statsRef.current.maxMs = 0;
    statsRef.current.jankCount = 0;
    statsRef.current.frames.fill(0);
    statsRef.current.cursor = 0;
    if (maxRef.current) maxRef.current.textContent = '0.0ms';
    if (jankRef.current) jankRef.current.textContent = '0';
  };

  if (!visible) return null;

  return (
    <div
      aria-label="帧率监控"
      className="fixed right-3 bottom-3 z-[9999] flex select-none items-center gap-2.5 rounded-xl bg-[#111215]/92 px-3 py-2 font-mono text-[11px] text-white/90 shadow-[0_8px_24px_rgba(0,0,0,0.35)] ring-1 ring-white/12 tabular-nums"
    >
      <div className="flex flex-col gap-0.5">
        <span ref={fpsRef} className="text-xs font-semibold text-emerald-400">
          -- FPS
        </span>
        <div className="flex items-center gap-2 text-[10px] text-white/60">
          <span>
            Max <strong ref={maxRef} className="font-medium text-white/90">0.0ms</strong>
          </span>
          <span>
            Jank <strong ref={jankRef} className="font-medium text-white/60">0</strong>
          </span>
        </div>
      </div>

      <canvas
        ref={canvasRef}
        width={120}
        height={26}
        className="block rounded bg-white/[0.04]"
      />

      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={handleReset}
          className="cursor-pointer rounded-md bg-white/10 px-1.5 py-1 text-[10px] text-white/80 transition-colors hover:bg-white/20"
        >
          重置
        </button>
        <button
          type="button"
          aria-label="隐藏帧率监控"
          title="隐藏 (Cmd+Shift+F 重新打开)"
          onClick={() => setVisible(false)}
          className="cursor-pointer rounded-md px-1.5 py-1 text-[10px] text-white/55 transition-colors hover:bg-white/15 hover:text-white"
        >
          ×
        </button>
      </div>
    </div>
  );
}
