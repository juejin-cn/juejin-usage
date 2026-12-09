import { useState } from 'react';
import { Segmented } from './components/Segmented';
import {
  IconLayoutDashboard,
  IconLayoutNavbar,
  IconReceipt2,
  IconRoute,
} from '@tabler/icons-react';
import { cn } from '@web/lib/utils';
import gatewayPreview from './assets/preview-gateway.webp';
import receiptPreview from './assets/preview-receipt.webp';
import trayConfigPreview from './assets/preview-tray-config.webp';
import trayPreview from './assets/preview-tray.webp';
import usagePreview from './assets/preview-usage.webp';

const views = [
  {
    id: 'overview',
    label: '用量总览',
    icon: IconLayoutDashboard,
    images: [
      {
        src: usagePreview,
        width: 2480,
        height: 1628,
        alt: '用量总览：今日费用与 Token 趋势、订阅额度卡片和全年活动热力图',
      },
    ],
  },
  {
    id: 'receipt',
    label: '会话小票',
    icon: IconReceipt2,
    images: [
      {
        src: receiptPreview,
        width: 1451,
        height: 1117,
        alt: '会话小票：按工具汇总 Token 与费用，可切换纸张风格并下载图片',
      },
    ],
  },
  {
    id: 'tray',
    label: '托盘小窗',
    icon: IconLayoutNavbar,
    images: [
      {
        src: trayPreview,
        width: 860,
        height: 1300,
        alt: '托盘小窗：不打开主窗口即可查看 Codex、Grok、Antigravity 等订阅剩余额度',
      },
      {
        src: trayConfigPreview,
        width: 860,
        height: 1300,
        alt: '托盘小窗：为 Claude Code、Codex、OpenCode 等工具一键接入网关并查看配置状态',
      },
    ],
  },
  {
    id: 'gateway',
    label: '模型网关',
    icon: IconRoute,
    images: [
      {
        src: gatewayPreview,
        width: 2480,
        height: 1628,
        alt: '模型网关：配置 Base URL 与 API Key，把 Claude、Qoder、WorkBuddy 等供应商接入本地网关',
      },
    ],
  },
] as const;

const viewOptions = views.map(({ id, label, icon: Icon }) => ({
  id,
  label: (
    <>
      <Icon size={15} aria-hidden="true" />
      <span className="sr-only sm:not-sr-only">{label}</span>
    </>
  ),
}));

type ViewId = (typeof views)[number]['id'];

export function DownloadPreview() {
  const [activeView, setActiveView] = useState<ViewId>('overview');
  const activeIndex = views.findIndex((view) => view.id === activeView);
  const active = views[activeIndex];
  const pair = active.images.length > 1;

  const panelClass = (index: number) =>
    cn(
      'absolute inset-0 motion-safe:transition-[opacity,translate,scale] motion-safe:duration-180 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:translate-x-0 motion-reduce:scale-100',
      index === activeIndex
        ? 'z-1 translate-x-0 scale-100 opacity-100'
        : index < activeIndex
          ? 'pointer-events-none z-0 -translate-x-2 scale-[0.985] opacity-0'
          : 'pointer-events-none z-0 translate-x-2 scale-[0.985] opacity-0',
    );

  return (
    <section aria-label="产品预览" className="download-preview relative isolate min-w-0 overflow-hidden rounded-[22px] p-[clamp(12px,2vw,30px)]">
      <div className="mb-4 flex justify-center">
        <Segmented appearance="pill" label="选择预览视图" options={viewOptions} value={activeView} onChange={setActiveView} />
      </div>
      <div className="relative overflow-hidden rounded-xl border border-white/40 bg-white/30 p-1">
        <div
          className={cn('relative overflow-hidden', pair && 'aspect-[4/3] rounded-lg bg-surface')}
          style={pair ? undefined : { aspectRatio: `${active.images[0].width} / ${active.images[0].height}` }}
        >
          {views.map((view, index) => (
            <div key={view.id} inert={activeView !== view.id} className={panelClass(index)}>
              {view.images.length > 1 ? (
                <div className="flex size-full items-center justify-center gap-[2.5%] px-[2%]">
                  {view.images.map((image) => (
                    <img
                      key={image.src}
                      src={image.src}
                      alt={image.alt}
                      width={image.width}
                      height={image.height}
                      loading="lazy"
                      decoding="async"
                      className="h-[94%] w-auto rounded-xl"
                    />
                  ))}
                </div>
              ) : (
                view.images.map((image) => (
                  <img
                    key={image.src}
                    src={image.src}
                    alt={image.alt}
                    width={image.width}
                    height={image.height}
                    fetchPriority={index === 0 ? 'high' : undefined}
                    loading={index === 0 ? 'eager' : 'lazy'}
                    decoding="async"
                    className="block size-full object-contain"
                  />
                ))
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
