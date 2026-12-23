import { createPortal } from 'react-dom';
import { ProviderIcon, hasProviderIcon } from '@/components/ProviderIcon';
import { createHeatScale } from './heat-scale';
import { useEffect, useMemo, useState } from 'react';
import {
  buildQrMatrix,
  formatUsd,
  type AnnualAgent,
  type AnnualReportData,
} from './catalog';

/**
 * Pixelarticons 2.4.2 · MIT, see pixelarticons-LICENSE.txt
 */
export function VolumeMuteIcon() {
  return (
    <svg aria-hidden="true" className="mute" viewBox="0 0 24 24" fill="currentColor">
      <path d="M13 22h-2v-2H9v-2h2V6H9V4h2V2h2v20Zm-4-4H7v-2h2v2Zm-2-8H5v4h2v2H3V8h4v2Zm10.001 5.224h-2v-2H17v-2h-1.999v-2h2v2H19v2h-1.999v2Zm3.999 0h-2v-2h2v2Zm0-4h-2v-2h2v2ZM9 8H7V6h2v2Z" />
    </svg>
  );
}

export function VolumePlayingIcon() {
  return (
    <svg aria-hidden="true" className="playing" viewBox="0 0 24 24" fill="currentColor">
      <path d="M13 22h-2v-2H9v-2h2V6H9V4h2V2h2v20Zm-4-4H7v-2h2v2Zm10 0h-4v-2h4v2ZM7 10H5v4h2v2H3V8h4v2Zm14 6h-2V8h2v8Zm-4-2h-2v-4h2v4ZM9 8H7V6h2v2Zm10 0h-4V6h4v2Z" />
    </svg>
  );
}

export function UsageChartIcon() {
  return (
    <svg aria-hidden="true" className="usage" viewBox="0 0 24 24" fill="currentColor">
      <path d="M4 2h16v2H4zm0 18h16v2H4zM2 4h2v16H2zm18 0h2v16h-2zM7 11h2v6H7zm4-4h2v10h-2zm4 6h2v4h-2z" />
    </svg>
  );
}

/** Icon shown in Pixel theme (after unlock) to switch into 3D Clay theme. */
export function ClayModeIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
      <path
        d="M12 3.2c-4.3 0-7.8 4.4-8.2 9.1-.4 4.1 2.4 7.5 8.2 7.5s8.6-3.4 8.2-7.5C19.8 7.6 16.3 3.2 12 3.2Z"
        fill="currentColor"
        opacity="0.18"
      />
      <path
        d="M12 3.5c-4.1 0-7.5 4.2-7.9 8.8-.3 3.9 2.3 7.2 7.9 7.2s8.2-3.3 7.9-7.2C19.5 7.7 16.1 3.5 12 3.5Z"
        stroke="currentColor"
        strokeWidth="2"
      />
      <ellipse cx="9.2" cy="9.2" rx="1.6" ry="2.6" transform="rotate(-24 9.2 9.2)" fill="currentColor" />
      <circle cx="15.4" cy="13.4" r="1.35" fill="currentColor" />
    </svg>
  );
}

/** Icon shown in Clay theme (after unlock) to switch back to 8-bit Pixel theme. */
export function PixelModeIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor">
      <path d="M2 2h5v5H2V2zm7 0h5v5H9V2zM2 9h5v5H2V9zm7 0h2v2H9V9zm3 0h2v2h-2V9zm-3 3h2v2H9v-2zm3 0h2v2h-2v-2z" />
    </svg>
  );
}

/* Crisp 16x16 Pixel-Art UI Icons for Pixel Theme */
export function PxBoltIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M9 1H6v3H5v3H3v2h5v6h2v-3h1V9h2V7H9V1z" />
    </svg>
  );
}

export function PxCalendarIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M4 1h2v2h4V1h2v2h2v12H2V3h2V1zm0 5v7h8V6H4zm2 2h2v2H6V8zm3 0h2v2H9V8z" />
    </svg>
  );
}

export function PxFlameIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M8 1h2v2h1v2h2v5h-1v2h-2v2H6v-2H4v-2H3V6h2v2h1V5h1V3h1V1zm0 8H7v3h2V9H8z" />
    </svg>
  );
}

export function PxCoinIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M5 2h6v1h2v2h1v6h-1v2h-2v1H5v-1H3v-2H2V5h1V3h2V2zm2 3v1H6v2h3v1H6v2h1v1h2v-1h1V9H7V8h3V6H9V5H7z" />
    </svg>
  );
}

export function PxChatIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M2 2h12v9H7l-3 3v-3H2V2zm3 3v2h2V5H5zm4 0v2h2V5H9z" />
    </svg>
  );
}

export function PxMoonIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M6 2h3v2H7v2H6v4h2v2h4v-1h2v2h-2v1H6v-1H4v-2H3V6h1V4h2V2zm5 2h2v2h-2V4z" />
    </svg>
  );
}

export function PxTrophyIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M4 2h8v2h2v3h-2v2h-2v2h2v2H4v-2h2V9H4V7H2V4h2V2zm-1 3v1h1V5H3zm10 0h-1v1h1V5z" />
    </svg>
  );
}

export function PxDownloadIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M7 2h2v6h2v2H9v1H7v-1H5V8h2V2zm-5 9h2v2h8v-2h2v4H2v-4z" />
    </svg>
  );
}

export function PxCopyIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M5 2h9v9h-2V4H5V2zM2 5h9v9H2V5zm2 2v5h5V7H4z" />
    </svg>
  );
}

export const ANNUAL_ACTIVITY_SHARE_URL = `${(import.meta.env.VITE_ROUTER_BASE ?? '/aiusage/').replace(/\/+$/, '')}/activity/2026-summary`;

export function PxReplayIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M10 1h2v1h-2zM4 2h9v1H4zm0 1h10v1H4zM2 4h2v4H2zm8 0h3v1h-3zm0 1h2v1h-2zM12 8h2v4h-2zM4 10h2v1H4zm-1 1h3v1H3zm-1 1h10v1H2zm1 1h9v1H3zm1 1h2v1H4z" />
    </svg>
  );
}

export function PxGiftIcon({ size = 17 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M3 1h3v1H3zm7 0h3v1h-3zM2 2h2v1H2zm4 0h4v1H6zm6 0h2v1h-2zM3 3h10v1H3zM1 4h6v3H1zm8 0h6v3H9zM2 8h5v7H2zm7 0h5v7H9z" />
    </svg>
  );
}

export function PosterSavePreviewModal({
  dataUrl,
  theme,
  onClose,
}: {
  dataUrl: string | null;
  theme: 'pixel' | 'clay';
  onClose: () => void;
}) {
  useEffect(() => {
    if (!dataUrl) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [dataUrl, onClose]);

  if (!dataUrl) return null;

  return createPortal(
    <div
      className={`poster-preview-backdrop ${theme}`}
      role="dialog"
      aria-modal="true"
      aria-label="长按保存年度总结海报"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="poster-preview-sheet">
        <div className="poster-preview-tip">长按下方海报保存到相册或转发好友</div>
        <img className="poster-preview-img" src={dataUrl} alt="年度总结海报" />
        <button className="poster-preview-close" type="button" onClick={onClose}>
          关闭预览
        </button>
      </div>
    </div>,
    document.body,
  );
}

export function PxCpuIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M5 1h2v2h2V1h2v2h2v2h2v2h-2v2h2v2h-2v2h-2v2H9v-2H7v2H5v-2H3v-2H1V9h2V7H1V5h2V3h2V1zm1 5v4h4V6H6z" />
    </svg>
  );
}

/**
 * Compute 36x7 compact annual heatmap levels (0..4) shared by Scene 09 UI & PNG poster canvas.
 */
export function buildMiniHeatmapLevels(data: AnnualReportData): number[][] {
  const scale = createHeatScale(data.daily);
  const COLS = 36;
  const ROWS = 7;
  const S = data.summary;
  const grid: number[][] = [];
  for (let c = 0; c < COLS; c++) {
    const col: number[] = [];
    const mIdx = Math.floor(c / 3);
    const mVal = data.monthlyTokensM[mIdx] || 0;
    for (let r = 0; r < ROWS; r++) {
      if (data.daily) {
        const days=(Date.UTC(data.user.year+1,0,1)-Date.UTC(data.user.year,0,1))/86400000;
        const dayOffset = Math.round((c * ROWS + r) * (days-1) / (COLS * ROWS-1));
        const date = new Date(Date.UTC(data.user.year, 0, 1 + dayOffset)).toISOString().slice(0, 10);
        const val = data.daily[date] || 0;
        const isPeak = date === S.peakDate;
        col.push(isPeak ? 4 : scale(val).level);
      } else {
        const seed = ((c * 37 + r * 19 + 11) % 100) / 100;
        const isPeak = c === COLS - 2 && r === 2;
        const intensity = mVal ? mVal / 3927 + seed / 3 : 0;
        col.push(isPeak ? 4 : Math.min(3, Math.ceil(intensity * 3)));
      }
    }
    grid.push(col);
  }
  return grid;
}

export function AnnualAgentIcon({
  agent,
  size = 18,
  className,
  poster = false,
}: {
  agent: Pick<AnnualAgent, 'id' | 'name'>;
  size?: number;
  className?: string;
  poster?: boolean;
}) {
  const isOther = agent.id === 'other' || agent.name === '其他';
  const matchedProvider = isOther
    ? null
    : hasProviderIcon(agent.id)
      ? agent.id
      : hasProviderIcon(agent.name)
        ? agent.name
        : null;

  if (matchedProvider) {
    return (
      <ProviderIcon
        provider={matchedProvider}
        size={size}
        onLightBackground
        className={className}
      />
    );
  }

  return (
    <svg className={className} width={size} height={size} aria-hidden="true">
      <use href={poster ? '#poster-ico-juejin' : '#ico-juejin'} />
    </svg>
  );
}

export function AnnualSprites({ theme, prefix = '' }: { theme: 'pixel' | 'clay'; prefix?: string }) {
  return (
    <svg aria-hidden="true" style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}>
      <defs>
        <linearGradient id={prefix + 'g-codex'} x1="12" x2="12" y1="3" y2="21" gradientUnits="userSpaceOnUse">
          <stop stopColor="#B1A7FF" />
          <stop offset="1" stopColor="#3941FF" />
        </linearGradient>
        <symbol id={prefix + 'ico-juejin'} viewBox="0 0 24 24">
          <rect width="24" height="24" rx={theme === 'pixel' ? 4 : 6} fill={theme === 'pixel' ? '#2578FF' : '#2B84FF'} />
          <path
            fill="#fff"
            transform="translate(2.4 2.4) scale(.8)"
            d="m12 14.316 7.454-5.88-2.022-1.625L12 11.1l-.004.003-5.432-4.288-2.02 1.624 7.452 5.88Zm0-7.247 2.89-2.298L12 2.453l-.004-.005-2.884 2.318 2.884 2.3Zm0 11.266-.005.002-9.975-7.87L0 12.088l.194.156 11.803 9.308 7.463-5.885L24 12.085l-2.023-1.624Z"
          />
        </symbol>
        <symbol id={prefix + 'ico-codex'} viewBox="0 0 24 24">
          <path
            d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275a.09.09 0 00.08.021 4.55 4.55 0 013.209.354 4.58 4.58 0 012.188 2.399c.21.51.314 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.44 4.44 0 01-3.555-1.801 4.6 4.6 0 01-.798-3.876.1.1 0 00-.021-.104 4.47 4.47 0 01-1.144-4.443c.337-1.112.982-1.985 1.933-2.618.42-.28.84-.45 1.247-.557a.1.1 0 00.065-.066 4.53 4.53 0 012.666-3.003zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"
            fill={`url(#${prefix}g-codex)`}
          />
        </symbol>
        <symbol id={prefix + 'ico-claude'} viewBox="0 0 24 24">
          <path
            clipRule="evenodd"
            fill="#D97757"
            fillRule="evenodd"
            d="M21 10.95H24v3.1h-3v3.03h-1.49V20H18v-2.92h-1.49V20H15v-2.92H9V20H7.49v-2.92H6V20H4.49v-2.92H3V14.05H0V10.95h3V5h18v5.95zM6 10.95h1.49V8.1H6v2.85zm10.51 0H18V8.1h-1.49v2.85z"
          />
        </symbol>
        <symbol id={prefix + 'ico-qoder'} viewBox="0 0 24 24">
          <path
            fill="#2ADB5C"
            d="M23.38 14.46v-4.06c0-2.3-1-4.15-2.75-5.08L11.61.57l-.09.17c1.68.89 2.64 2.67 2.64 4.9v4.06c0 4.4-2.88 7.52-6.86 7.52-1.1 0-2.16-.25-3.1-.74l9 4.74c1.3.63 2.75.8 4.18.48 1.43-.33 2.7-1.08 3.66-2.16l1.98.9A1.75 1.75 0 0025.5 18.8v-7.33z"
          />
          <path
            fill="#2B3448"
            d="M11.62.58C9.96-.24 7.99-.18 6.32.72 2.48 2.79 0 6.84 0 11.24v2.38c0 2.09 1.07 3.98 2.73 5.05l9.02 4.75c-1.66-.87-2.73-2.68-2.73-5.05v-4.06c0-4.4 2.48-8.45 6.32-10.52-1.18-.58-2.47-.83-3.72-.78z"
          />
        </symbol>
        <symbol id={prefix + 'ico-cursor'} viewBox="0 0 24 24">
          <path
            fill="#0485F7"
            d="M22.1 5.68L12.5.14a1 1 0 00-1 0L1.9 5.68a.84.84 0 00-.42.73v11.18c0 .3.16.58.42.73l9.6 5.55a1 1 0 001 0l9.6-5.55a.84.84 0 00.42-.73V6.41a.84.84 0 00-.42-.73zm-.6 1.18L12.23 22.92c-.06.11-.23.06-.23-.06V12.34a.59.59 0 00-.3-.51L2.6 6.57c-.11-.06-.06-.23.06-.23h18.55c.26 0 .43.29.3.52z"
          />
        </symbol>

        {theme === 'pixel' ? (
          <>
            <symbol id={prefix + 'pet-yoyo'} viewBox="0 0 16 16" shapeRendering="crispEdges">
              <rect x="6" y="1" width="4" height="1" fill="#4B95FF" />
              <rect x="5" y="2" width="6" height="1" fill="#4B95FF" />
              <rect x="4" y="3" width="8" height="2" fill="#2578FF" />
              <rect x="3" y="5" width="10" height="6" fill="#2578FF" />
              <rect x="2" y="8" width="12" height="3" fill="#2578FF" />
              <rect x="3" y="11" width="11" height="2" fill="#1852B8" />
              <rect x="5" y="4" width="2" height="1" fill="#103678" />
              <rect x="9" y="4" width="2" height="1" fill="#103678" />
              <rect x="7" y="5" width="2" height="1" fill="#103678" />
              <rect x="7" y="7" width="2" height="4" fill="#FFD94D" />
              <rect x="6" y="8" width="4" height="2" fill="#FFD94D" />
              <rect x="7" y="8" width="2" height="2" fill="#FFF3B8" />
              <rect x="5" y="13" width="2" height="2" fill="#FFD3C2" />
              <rect x="9" y="13" width="2" height="2" fill="#FFD3C2" />
              <rect x="4" y="14" width="3" height="1" fill="#1852B8" />
              <rect x="9" y="14" width="3" height="1" fill="#1852B8" />
            </symbol>
            <symbol id={prefix + 'pet-hawking'} viewBox="0 0 16 16" shapeRendering="crispEdges">
              <rect x="1" y="7" width="3" height="2" fill="#E4A712" />
              <rect x="12" y="6" width="3" height="2" fill="#E4A712" />
              <rect x="6" y="1" width="4" height="1" fill="#FFA473" />
              <rect x="4" y="2" width="8" height="2" fill="#FF7A45" />
              <rect x="3" y="4" width="10" height="7" fill="#FF7A45" />
              <rect x="4" y="11" width="8" height="1" fill="#D95823" />
              <rect x="5" y="5" width="2" height="2" fill="#FFE67A" />
              <rect x="9" y="5" width="2" height="2" fill="#FFE67A" />
              <rect x="6" y="6" width="1" height="1" fill="#6E2E06" />
              <rect x="10" y="6" width="1" height="1" fill="#6E2E06" />
              <rect x="2" y="9" width="12" height="2" fill="#FFD94D" />
              <rect x="4" y="8" width="8" height="1" fill="#FFF1A8" />
              <rect x="4" y="12" width="2" height="3" fill="#D95823" />
              <rect x="7" y="12" width="2" height="3" fill="#FF7A45" />
              <rect x="10" y="12" width="2" height="3" fill="#D95823" />
            </symbol>
            <symbol id={prefix + 'pet-click'} viewBox="0 0 16 16" shapeRendering="crispEdges">
              <rect x="6" y="1" width="3" height="3" fill="#FFFFFF" />
              <rect x="10" y="1" width="3" height="3" fill="#FFFFFF" />
              <rect x="7" y="2" width="1" height="1" fill="#175C42" />
              <rect x="11" y="2" width="1" height="1" fill="#175C42" />
              <rect x="3" y="4" width="10" height="2" fill="#5CE0AE" />
              <rect x="4" y="6" width="8" height="2" fill="#27BA84" />
              <rect x="5" y="8" width="6" height="2" fill="#27BA84" />
              <rect x="3" y="10" width="7" height="2" fill="#1C986B" />
              <rect x="7" y="12" width="3" height="2" fill="#1C986B" />
              <rect x="8" y="6" width="3" height="2" fill="#FF92A8" />
              <rect x="9" y="6" width="1" height="1" fill="#8C2640" />
            </symbol>
          </>
        ) : (
          <>
            <symbol id={prefix + 'pet-yoyo'} viewBox="0 0 96 96">
              <defs>
                <radialGradient id={prefix + 'cy'} cx="35%" cy="28%" r="72%">
                  <stop offset="0%" stopColor="#6BB1FF" />
                  <stop offset="65%" stopColor="#2B84FF" />
                  <stop offset="100%" stopColor="#1761D1" />
                </radialGradient>
              </defs>
              <rect x="38" y="72" width="8" height="12" rx="4" fill="#FFD5C7" />
              <rect x="50" y="72" width="8" height="12" rx="4" fill="#FFD5C7" />
              <ellipse cx="41" cy="84" rx="7" ry="4" fill="#1E6DE0" />
              <ellipse cx="55" cy="84" rx="7" ry="4" fill="#1E6DE0" />
              <path
                d="M48 11 C31 11 21 35 18 52 C15 67 26 76 44 77 C56 78 69 79 77 81 C81 82 80 75 75 71 C78 63 80 53 77 42 C73 27 63 11 48 11 Z"
                fill={`url(#${prefix}cy)`}
              />
              <ellipse cx="40" cy="24" rx="9" ry="5" fill="rgba(255,255,255,.35)" transform="rotate(-22 40 24)" />
              <path
                d="M40 28 Q43 25 46 28 M53 28 Q56 30 59 28 M39 32 Q48 38 58 34"
                fill="none"
                stroke="#103A7A"
                strokeWidth="2.6"
                strokeLinecap="round"
              />
              <path
                d="M48 43 L51.5 50 L59 51 L53.5 56.5 L55 64 L48 60 L41 64 L42.5 56.5 L37 51 L44.5 50 Z"
                fill="#FFD94D"
              />
            </symbol>
            <symbol id={prefix + 'pet-hawking'} viewBox="0 0 96 96">
              <defs>
                <radialGradient id={prefix + 'ch'} cx="34%" cy="26%" r="75%">
                  <stop offset="0%" stopColor="#FFB37B" />
                  <stop offset="60%" stopColor="#FF8C42" />
                  <stop offset="100%" stopColor="#DC6118" />
                </radialGradient>
              </defs>
              <path
                d="M16 58 C12 48 34 38 58 38 C76 38 86 43 84 49"
                fill="none"
                stroke="#F5C332"
                strokeWidth="9"
                strokeLinecap="round"
              />
              <rect x="30" y="68" width="9" height="16" rx="4.5" fill="#E36A1F" />
              <rect x="40" y="70" width="9" height="16" rx="4.5" fill="#EE762B" />
              <rect x="50" y="70" width="9" height="16" rx="4.5" fill="#EE762B" />
              <rect x="60" y="68" width="9" height="16" rx="4.5" fill="#E36A1F" />
              <path
                d="M48 13 C33 13 24 28 23 54 C23 69 34 75 48 75 C62 75 73 69 73 54 C72 28 63 13 48 13 Z"
                fill={`url(#${prefix}ch)`}
              />
              <ellipse cx="40" cy="24" rx="10" ry="5" fill="rgba(255,255,255,.35)" transform="rotate(-18 40 24)" />
              <path
                d="M14 57 C17 67 42 68 64 61 C79 56 86 50 83 45"
                fill="none"
                stroke="#FFE066"
                strokeWidth="10"
                strokeLinecap="round"
              />
              <path
                d="M36 36 L47 36 C47 43 44 46 41.5 46 C38.5 46 36 43 36 36 Z M49 36 L60 36 C60 43 57.5 46 54.5 46 C51.5 46 49 43 49 36 Z"
                fill="#FFE475"
              />
              <circle cx="41.5" cy="40" r="2.2" fill="#6E2E06" />
              <circle cx="54.5" cy="40" r="2.2" fill="#6E2E06" />
            </symbol>
            <symbol id={prefix + 'pet-click'} viewBox="0 0 96 96">
              <defs>
                <radialGradient id={prefix + 'cc'} cx="35%" cy="28%" r="72%">
                  <stop offset="0%" stopColor="#8DF2CE" />
                  <stop offset="60%" stopColor="#3BD49E" />
                  <stop offset="100%" stopColor="#1EA374" />
                </radialGradient>
              </defs>
              <circle cx="48" cy="24" r="9" fill="#FFFFFF" />
              <circle cx="60" cy="22" r="9" fill="#FFFFFF" />
              <circle cx="50" cy="24" r="3.4" fill="#134E3A" />
              <circle cx="62" cy="22" r="3.4" fill="#134E3A" />
              <path
                d="M27 32 L69 29 C76 28.5 79 35 76 41 L57 78 C54 84 46 84 43 78 L36 66 L26 73 C21 76 16 71 19 66 L27 54 L22 42 C19.5 36.5 22 32.3 27 32 Z"
                fill={`url(#${prefix}cc)`}
              />
              <ellipse cx="42" cy="39" rx="10" ry="4" fill="rgba(255,255,255,.4)" transform="rotate(-12 42 39)" />
              <ellipse cx="59" cy="41" rx="7" ry="4.8" fill="#FF92A8" />
              <line x1="56.5" y1="41" x2="61.5" y2="41" stroke="#8C2640" strokeWidth="2.2" strokeLinecap="round" />
            </symbol>
          </>
        )}
      </defs>
    </svg>
  );
}

export function QrCodeSvg({
  url,
  fg = '#1F2A44',
  bg = '#FFFFFF',
  accent = '#2B84FF',
  rounded = true,
}: {
  url: string;
  fg?: string;
  bg?: string;
  accent?: string;
  rounded?: boolean;
}) {
  const { vb, cells } = useMemo(() => {
    const mat = buildQrMatrix(url);
    const n = mat.length;
    const pad = 2;
    const out: { x: number; y: number; fill: string }[] = [];
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (!mat[y][x]) continue;
        const isFinder = (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
        out.push({ x: x + pad, y: y + pad, fill: isFinder ? accent : fg });
      }
    }
    return { vb: n + pad * 2, cells: out };
  }, [url, fg, accent]);

  const r = rounded ? 0.34 : 0;
  return (
    <svg
      viewBox={`0 0 ${vb} ${vb}`}
      width="100%"
      height="100%"
      shapeRendering={rounded ? 'geometricPrecision' : 'crispEdges'}
    >
      <rect width={vb} height={vb} rx={rounded ? 2.5 : 0} fill={bg} />
      {cells.map((c) => (
        <rect key={`${c.x}-${c.y}`} x={c.x} y={c.y} width={1} height={1} rx={r} fill={c.fill} />
      ))}
    </svg>
  );
}

export function CountUpValue({
  target,
  active,
  usd = false,
  decimals = 0,
  duration,
}: {
  target: number;
  active: boolean;
  usd?: boolean;
  decimals?: number;
  duration?: number;
}) {
  const [val, setVal] = useState(target);

  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const t0 = performance.now();
    const dur = duration ?? (usd ? 820 : 720);
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      setVal(target * eased);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, target, usd, duration]);

  if (usd) {
    return <>{formatUsd(val)}</>;
  }
  return <>{val.toLocaleString('en-US', { maximumFractionDigits: decimals })}</>;
}

export function getStagePoint(stage: HTMLElement | null, el: Element | null): [number, number] {
  if (!stage || !el) return [0, 0];
  const sr = stage.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return [r.left - sr.left + r.width / 2, r.top - sr.top + r.height / 2];
}

const modelColors = ['#2578ff', '#21ae87', '#8864db', '#ed9940', '#e56181'];

export function ModelShareBar({ data, theme, onActivate }: {
  data: AnnualReportData;
  theme: 'pixel' | 'clay';
  onActivate: (bar: HTMLDivElement) => void;
}) {
  const pixel = theme === 'pixel';
  const { totalTokens, shareRate } = data.summary;
  const segments = data.topModels.map(({ name, tokens }, i) => ({
    name, share: 100 * tokens / (totalTokens || 1), color: modelColors[i],
  }));
  const rest = totalTokens - data.topModels.reduce((sum, m) => sum + m.tokens, 0);
  if (rest > 0) segments.push({ name: '其他模型', share: 100 * rest / totalTokens, color: '#a2aec4' });
  const bars = data.preview ? [
    { name: '你 14%', share: 100 - shareRate, color: '#3b4e7a' },
    { name: data.leadingModel, share: shareRate, color: 'var(--blue)' },
  ] : segments;
  return (
    <div className={pixel ? 'px-card hp-box' : 'clay clay-bar-box'} style={{ maxWidth: 600 }}>
      <div className={pixel ? 'hp-bar' : 'clay-bar'} onClick={e => onActivate(e.currentTarget)}>
        {bars.map(({ name, share, color }, i) => (
          <div key={i} className={pixel ? 'hp-seg' : 'clay-seg'}
            title={data.preview ? name : `${name} · ${share.toFixed(1)}%`}
            style={{ '--w': `${share}%`, background: color } as React.CSSProperties}>
            {data.preview && name}
          </div>
        ))}
      </div>
      {!data.preview && (
        <div className="model-share-key">
          {segments.map(({ name, share, color }, i) => (
            <span key={i} title={name}>
              <i style={{ background: color }} />
              {name} {share < 0.1 ? '<0.1' : share.toFixed(1)}%
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
