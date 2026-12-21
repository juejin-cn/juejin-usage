import { useEffect, useState } from 'react';
import { Button, Chip, Surface, Switch } from '@heroui/react';
import { StatusBanner } from './StatusBanner';
import {
  getTauriDesktopBridge,
  type TauriWidgetId,
  type TauriWidgetLayer,
  type TauriWidgetMaterial,
  type TauriWidgetPreferences,
} from '@/lib/tauri-desktop';
import { cn } from '@/lib/utils';

interface WidgetMeta {
  id: TauriWidgetId;
  title: string;
  sizeTag: string;
  preview: 'pulse' | 'mix' | 'heatmap' | 'ticker';
}

const WIDGET_CATALOG: WidgetMeta[] = [
  { id: 'today-pulse', title: '今日脉冲', sizeTag: '2×2', preview: 'pulse' },
  { id: 'token-mix', title: '工具与模型分布', sizeTag: '4×2', preview: 'mix' },
  { id: 'usage-heatmap', title: '编程热力图', sizeTag: '4×2', preview: 'heatmap' },
  { id: 'cost-ticker', title: '7日消耗趋势', sizeTag: '4×2', preview: 'ticker' },
];

const LAYER_OPTIONS: Array<{ value: TauriWidgetLayer; label: string }> = [
  { value: 'desktop', label: '贴在桌面' },
  { value: 'floating', label: '始终置顶' },
];

const MATERIAL_OPTIONS: Array<{ value: TauriWidgetMaterial; label: string }> = [
  { value: 'glass', label: '系统毛玻璃' },
  { value: 'dark-glass', label: '深色 HUD' },
  { value: 'solid', label: '纯色' },
];

function WidgetMiniPreview({ kind, material }: { kind: WidgetMeta['preview']; material: TauriWidgetMaterial }) {
  const dark = material === 'dark-glass';
  const frameClass = cn(
    'relative flex h-[74px] w-full flex-col justify-between overflow-hidden rounded-[14px] p-2.5 transition-colors',
    dark
      ? 'bg-gradient-to-br from-[#1b1f2a] to-[#11131a] text-white ring-1 ring-inset ring-white/15'
      : material === 'glass'
        ? 'bg-default/65 text-foreground ring-1 ring-inset ring-white/40 dark:bg-white/8 dark:ring-white/15'
        : 'bg-background text-foreground ring-1 ring-inset ring-separator/60',
  );

  if (kind === 'pulse') {
    return (
      <div className={frameClass}>
        <div className="flex items-center justify-between">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-500">
            +18%
          </span>
        </div>
        <div className="text-[15px] font-bold leading-none tabular-nums">$4.82</div>
        <div className="flex h-3.5 items-end gap-[2px]">
          {[28, 42, 35, 68, 52, 84, 60, 100, 48, 72].map((h, i) => (
            <span
              key={i}
              className="flex-1 rounded-t-[1.5px]"
              style={{
                height: `${h}%`,
                background: i === 7 ? '#1f80ff' : 'rgba(31, 128, 255, 0.42)',
              }}
            />
          ))}
        </div>
      </div>
    );
  }

  if (kind === 'mix') {
    return (
      <div className={frameClass}>
        <div className="flex items-baseline justify-between">
          <span className="text-[14px] font-bold leading-none tabular-nums">12.4M</span>
          <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-500">
            Cache 64%
          </span>
        </div>
        <div className="flex items-center gap-2 text-[9px] opacity-70">
          <span className="inline-flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-[#f97316]" /> Claude 54%
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-[#1f80ff]" /> Codex 31%
          </span>
        </div>
        <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
          <span className="h-full w-[54%] bg-[#f97316]" />
          <span className="h-full w-[31%] bg-[#1f80ff]" />
          <span className="h-full w-[15%] bg-[#10b981]" />
        </div>
      </div>
    );
  }

  if (kind === 'heatmap') {
    const levels = [0, 1, 2, 3, 1, 2, 4, 2, 0, 3, 4, 2, 1, 3, 2, 4, 1, 0, 2, 3, 4, 2, 3, 1];
    return (
      <div className={frameClass}>
        <div className="flex items-center justify-between">
          <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-amber-500">
            14 天连击
          </span>
          <span className="text-[9px] opacity-60">12W</span>
        </div>
        <div className="grid grid-cols-8 gap-[3px]">
          {levels.map((lvl, idx) => (
            <span
              key={idx}
              className="aspect-square rounded-[2px]"
              style={{
                background:
                  lvl === 0
                    ? dark
                      ? 'rgba(255,255,255,0.1)'
                      : 'rgba(128,128,140,0.16)'
                    : `rgba(34, 197, 94, ${0.22 + lvl * 0.19})`,
              }}
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className={frameClass}>
      <div className="flex items-baseline justify-between">
        <span className="text-[14px] font-bold leading-none tabular-nums">$28.60</span>
        <span className="text-[9px] opacity-60">7D</span>
      </div>
      <div className="flex h-8 items-end gap-1.5">
        {[36, 54, 42, 78, 62, 48, 100].map((h, i) => (
          <span
            key={i}
            className="flex-1 rounded-t-[3px]"
            style={{
              height: `${h}%`,
              background: i === 6 ? '#1f80ff' : 'rgba(31, 128, 255, 0.35)',
            }}
          />
        ))}
      </div>
    </div>
  );
}

export function TauriWidgetSettings() {
  const bridge = getTauriDesktopBridge();
  const [prefs, setPrefs] = useState<TauriWidgetPreferences | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!bridge?.getWidgetPreferences) return;
    let active = true;
    bridge
      .getWidgetPreferences()
      .then((value) => {
        if (active) {
          setPrefs(value);
          setError(null);
        }
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });
    const stop = bridge.onWidgetPreferences?.((value) => {
      if (active) setPrefs(value);
    });
    return () => {
      active = false;
      stop?.();
    };
  }, [bridge]);

  if (!bridge?.getWidgetPreferences || !bridge.setWidgetPreferences) return null;

  const update = async (changes: Parameters<NonNullable<typeof bridge.setWidgetPreferences>>[0]) => {
    setBusy(true);
    setError(null);
    try {
      const next = await bridge.setWidgetPreferences!(changes);
      setPrefs(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const layer = prefs?.layer ?? 'desktop';
  const material = prefs?.material ?? 'glass';
  const locked = prefs?.locked ?? false;

  return (
    <div className="flex flex-col gap-3">
      {error ? <StatusBanner tone="error" title={error} /> : null}
      <Surface variant="secondary" className="rounded-xl p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1 rounded-lg bg-default/70 p-0.5">
              {LAYER_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  disabled={busy}
                  onClick={() => void update({ layer: opt.value })}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer border-0',
                    layer === opt.value
                      ? 'bg-background text-foreground shadow-xs'
                      : 'bg-transparent text-muted hover:text-foreground',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 rounded-lg bg-default/70 p-0.5">
              {MATERIAL_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  disabled={busy}
                  onClick={() => void update({ material: opt.value })}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer border-0',
                    material === opt.value
                      ? 'bg-background text-foreground shadow-xs'
                      : 'bg-transparent text-muted hover:text-foreground',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium">锁定位置</span>
              <Switch
                size="sm"
                aria-label="锁定位置"
                isSelected={locked}
                isDisabled={busy}
                onChange={(checked) => void update({ locked: checked })}
              >
                <Switch.Content>
                  <Switch.Control className="ring-1 ring-inset ring-border/70">
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>
            </div>

            <Button
              size="sm"
              variant="secondary"
              isDisabled={busy}
              onPress={() => void update({ resetPositions: true })}
            >
              重置位置
            </Button>
          </div>
        </div>
      </Surface>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {WIDGET_CATALOG.map((item) => {
          const enabled = prefs?.widgets?.[item.id]?.enabled ?? false;
          return (
            <Surface
              key={item.id}
              variant="secondary"
              className="flex flex-col gap-2.5 rounded-xl p-3"
            >
              <WidgetMiniPreview kind={item.preview} material={material} />
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-semibold">{item.title}</span>
                  <Chip size="sm" variant="soft" className="h-5 px-1.5 text-[10px]">
                    {item.sizeTag}
                  </Chip>
                </div>
                <Switch
                  size="sm"
                  aria-label={`开启${item.title}`}
                  isSelected={enabled}
                  isDisabled={busy}
                  onChange={(checked) => void update({ toggle: [item.id, checked] })}
                >
                  <Switch.Content>
                    <Switch.Control className="ring-1 ring-inset ring-border/70">
                      <Switch.Thumb />
                    </Switch.Control>
                  </Switch.Content>
                </Switch>
              </div>
            </Surface>
          );
        })}
      </div>
    </div>
  );
}
