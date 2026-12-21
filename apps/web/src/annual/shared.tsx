import { ProviderIcon, hasProviderIcon } from '@/components/ProviderIcon';
import { copyShareCardPng, downloadShareCardPng } from '@/lib/share-card-image';
import { createHeatScale } from './heat-scale';
import { useEffect, useMemo, useState } from 'react';
import {
  buildQrMatrix,
  formatUsd,
  splitTokenDisplay,
  type AnnualAgent,
  type AnnualReportData,
  type Persona,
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

export function PxReplayIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
      <path d="M7 2h4v2h2v3h-2V5H7v2L4 4.5 7 2zm2 12H5v-2H3V9h2v2h4V9l3 2.5L9 14z" />
    </svg>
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

const JUEJIN_LOGO_PATH =
  'm12 14.316 7.454-5.88-2.022-1.625L12 11.1l-.004.003-5.432-4.288-2.02 1.624 7.452 5.88Zm0-7.247 2.89-2.298L12 2.453l-.004-.005-2.884 2.318 2.884 2.3Zm0 11.266-.005.002-9.975-7.87L0 12.088l.194.156 11.803 9.308 7.463-5.885L24 12.085l-2.023-1.624Z';

type PixelRect = [number, number, number, number, string];

const PIXEL_PET_RECTS: Record<string, PixelRect[]> = {
  '#pet-yoyo': [
    [6, 1, 4, 1, '#4B95FF'], [5, 2, 6, 1, '#4B95FF'],
    [4, 3, 8, 2, '#2578FF'], [3, 5, 10, 6, '#2578FF'],
    [2, 8, 12, 3, '#2578FF'], [3, 11, 11, 2, '#1852B8'],
    [5, 4, 2, 1, '#103678'], [9, 4, 2, 1, '#103678'], [7, 5, 2, 1, '#103678'],
    [7, 7, 2, 4, '#FFD94D'], [6, 8, 4, 2, '#FFD94D'], [7, 8, 2, 2, '#FFF3B8'],
    [5, 13, 2, 2, '#FFD3C2'], [9, 13, 2, 2, '#FFD3C2'],
    [4, 14, 3, 1, '#1852B8'], [9, 14, 3, 1, '#1852B8'],
  ],
  '#pet-hawking': [
    [1, 7, 3, 2, '#E4A712'], [12, 6, 3, 2, '#E4A712'],
    [6, 1, 4, 1, '#FFA473'], [4, 2, 8, 2, '#FF7A45'],
    [3, 4, 10, 7, '#FF7A45'], [4, 11, 8, 1, '#D95823'],
    [5, 5, 2, 2, '#FFE67A'], [9, 5, 2, 2, '#FFE67A'],
    [6, 6, 1, 1, '#6E2E06'], [10, 6, 1, 1, '#6E2E06'],
    [2, 9, 12, 2, '#FFD94D'], [4, 8, 8, 1, '#FFF1A8'],
    [4, 12, 2, 3, '#D95823'], [7, 12, 2, 3, '#FF7A45'], [10, 12, 2, 3, '#D95823'],
  ],
  '#pet-click': [
    [6, 1, 3, 3, '#FFFFFF'], [10, 1, 3, 3, '#FFFFFF'],
    [7, 2, 1, 1, '#175C42'], [11, 2, 1, 1, '#175C42'],
    [3, 4, 10, 2, '#5CE0AE'], [4, 6, 8, 2, '#27BA84'],
    [5, 8, 6, 2, '#27BA84'], [3, 10, 7, 2, '#1C986B'],
    [7, 12, 3, 2, '#1C986B'],
    [8, 6, 3, 2, '#FF92A8'], [9, 6, 1, 1, '#8C2640'],
  ],
};

function drawJuejinBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  radius: number,
  bgColor = '#2578FF',
) {
  ctx.save();
  ctx.fillStyle = bgColor;
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, radius);
  ctx.fill();
  ctx.translate(x + size * 0.1, y + size * 0.1);
  ctx.scale((size * 0.8) / 24, (size * 0.8) / 24);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill(new Path2D(JUEJIN_LOGO_PATH));
  ctx.restore();
}

function drawPixelPet(
  ctx: CanvasRenderingContext2D,
  petId: string,
  x: number,
  y: number,
  size: number,
) {
  const rects = PIXEL_PET_RECTS[petId] ?? PIXEL_PET_RECTS['#pet-hawking'];
  const unit = size / 16;
  ctx.save();
  for (const [rx, ry, rw, rh, fill] of rects) {
    ctx.fillStyle = fill;
    ctx.fillRect(
      Math.round(x + rx * unit),
      Math.round(y + ry * unit),
      Math.ceil(rw * unit),
      Math.ceil(rh * unit),
    );
  }
  ctx.restore();
}

function drawSegmentedBar(
  ctx: CanvasRenderingContext2D,
  agents: AnnualAgent[],
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  gap: number,
  colors: string[],
) {
  if (!agents.length) return;
  const totalShare = agents.reduce((sum, a) => sum + Math.max(0, a.share), 0) || 100;
  const usableW = Math.max(0, width - gap * Math.max(0, agents.length - 1));
  let curX = x;
  agents.forEach((a, i) => {
    const isLast = i === agents.length - 1;
    const rawW = isLast
      ? Math.max(0, x + width - curX)
      : Math.max(10, Math.round((usableW * Math.max(0, a.share)) / totalShare));
    const segW = Math.min(rawW, Math.max(0, x + width - curX));
    if (segW <= 0) return;
    ctx.fillStyle = colors[i % colors.length];
    ctx.beginPath();
    ctx.roundRect(curX, y, segW, height, radius);
    ctx.fill();
    curX += segW + gap;
  });
}

function splitCtaSubLines(ctaSub: string): string[] {
  const parts = ctaSub
    .split(/\s*·\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length >= 2 ? [parts[0], parts.slice(1).join(' · ')] : [ctaSub];
}

export function renderPixelPosterCanvas(
  data: AnnualReportData,
  persona: Persona,
  rateLabel: string,
): HTMLCanvasElement {
  const S = data.summary;
  const DPR = 2;
  const W = 920;
  const H = 1360;
  const cv = document.createElement('canvas');
  cv.width = W * DPR;
  cv.height = H * DPR;
  const ctx = cv.getContext('2d');
  if (!ctx) return cv;
  ctx.scale(DPR, DPR);

  const rrect = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  };

  // 1. Warm cream pixel-grid backdrop matching .yr-background
  ctx.fillStyle = '#FAF6E8';
  ctx.fillRect(0, 0, W, H);
  const bottomGrad = ctx.createLinearGradient(0, 1140, 0, H);
  bottomGrad.addColorStop(0, 'rgba(227, 219, 198, 0)');
  bottomGrad.addColorStop(1, '#E3DBC6');
  ctx.fillStyle = bottomGrad;
  ctx.fillRect(0, 1140, W, 220);
  ctx.strokeStyle = 'rgba(37, 120, 255, 0.045)';
  ctx.lineWidth = 1;
  for (let gx = 0; gx <= W; gx += 18) {
    ctx.beginPath();
    ctx.moveTo(gx + 0.5, 0);
    ctx.lineTo(gx + 0.5, H);
    ctx.stroke();
  }
  for (let gy = 0; gy <= H; gy += 18) {
    ctx.beginPath();
    ctx.moveTo(0, gy + 0.5);
    ctx.lineTo(W, gy + 0.5);
    ctx.stroke();
  }

  const PX_FONT = "'Fusion Pixel 12px Proportional SC', system-ui, sans-serif";
  const fillBoldPx = (text: string, x: number, y: number, maxWidth?: number) => {
    if (maxWidth !== undefined) {
      ctx.fillText(text, x, y, maxWidth);
      ctx.fillText(text, x + 1, y, maxWidth);
    } else {
      ctx.fillText(text, x, y);
      ctx.fillText(text, x + 1, y);
    }
  };

  const drawTile = (
    x: number,
    y: number,
    w: number,
    h: number,
    fill = '#F4F8FE',
    border = '#DCE5F4',
    shadow = '#C5D4EC',
  ) => {
    ctx.fillStyle = shadow;
    rrect(x + 5, y + 5, w, h, 12);
    ctx.fill();
    ctx.fillStyle = fill;
    rrect(x, y, w, h, 12);
    ctx.fill();
    ctx.strokeStyle = border;
    ctx.lineWidth = 3;
    rrect(x, y, w, h, 12);
    ctx.stroke();
  };

  // 2. Top HUD brand pill (稀土掘金) + SAVE #YEAR badge
  ctx.font = `400 24px ${PX_FONT}`;
  const brandLabel = '稀土掘金';
  const brandPillW = Math.max(190, Math.ceil(ctx.measureText(brandLabel).width) + 82);
  ctx.fillStyle = '#BAC9E3';
  rrect(52, 36, brandPillW, 56, 10);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  rrect(52, 30, brandPillW, 56, 10);
  ctx.fill();
  ctx.strokeStyle = '#D0DDF2';
  ctx.lineWidth = 3;
  rrect(52, 30, brandPillW, 56, 10);
  ctx.stroke();
  drawJuejinBadge(ctx, 64, 39, 38, 7, '#2578FF');
  ctx.fillStyle = '#1D203B';
  fillBoldPx(brandLabel, 114, 67);

  ctx.fillStyle = '#E4BC4C';
  rrect(672, 36, 196, 56, 10);
  ctx.fill();
  ctx.fillStyle = '#FFF5D1';
  rrect(672, 30, 196, 56, 10);
  ctx.fill();
  ctx.strokeStyle = '#F2D379';
  ctx.lineWidth = 3;
  rrect(672, 30, 196, 56, 10);
  ctx.stroke();
  ctx.fillStyle = '#9C6C00';
  ctx.font = `400 22px ${PX_FONT}`;
  ctx.textAlign = 'center';
  fillBoldPx(`SAVE #${data.user.year}`, 770, 66);
  ctx.textAlign = 'left';

  // 3. Main Gold Save Cartridge Frame
  ctx.fillStyle = '#E4BC4C';
  rrect(60, 118, 816, 1192, 16);
  ctx.fill();
  ctx.fillStyle = '#FFFDF5';
  rrect(52, 108, 816, 1192, 16);
  ctx.fill();
  ctx.strokeStyle = '#F2D379';
  ctx.lineWidth = 5;
  rrect(52, 108, 816, 1192, 16);
  ctx.stroke();

  // 4. Header: Pixel Pet + Handle + Persona + Rarity
  ctx.fillStyle = '#E6F0FF';
  rrect(92, 144, 88, 88, 12);
  ctx.fill();
  ctx.strokeStyle = '#C3DAFF';
  ctx.lineWidth = 3;
  rrect(92, 144, 88, 88, 12);
  ctx.stroke();
  drawPixelPet(ctx, persona.pet, 99, 151, 74);

  ctx.font = `400 18px ${PX_FONT}`;
  const rarityW = Math.min(240, ctx.measureText(persona.rarity).width + 28);
  ctx.fillStyle = '#E6F0FF';
  rrect(828 - rarityW, 150, rarityW, 34, 7);
  ctx.fill();
  ctx.fillStyle = '#1852B8';
  ctx.textAlign = 'center';
  ctx.fillText(persona.rarity, 828 - rarityW / 2, 173, rarityW - 16);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#1D203B';
  ctx.font = `400 34px ${PX_FONT}`;
  fillBoldPx(`@${data.user.handle}`, 200, 182, Math.max(160, 828 - rarityW - 216));

  ctx.font = `400 22px ${PX_FONT}`;
  const personaW = Math.min(400, ctx.measureText(persona.short).width + 28);
  ctx.fillStyle = '#FFF5D1';
  rrect(200, 196, personaW, 36, 6);
  ctx.fill();
  ctx.strokeStyle = '#F2D379';
  ctx.lineWidth = 2;
  rrect(200, 196, personaW, 36, 6);
  ctx.stroke();
  ctx.fillStyle = '#5A3B00';
  fillBoldPx(persona.short, 214, 222, personaW - 28);

  // 5. Bento Row 1: Left Hero Token + Mini Heatmap | Right Active Days + Streak
  const tokenText = splitTokenDisplay(S.totalTokens).formatted;
  const peakText = splitTokenDisplay(S.peakTokens).formatted;
  drawTile(92, 256, 480, 286, '#FFFFFF', '#DCE5F4', '#C5D4EC');
  ctx.fillStyle = '#4B5374';
  ctx.font = `400 20px ${PX_FONT}`;
  ctx.fillText('⚡ 年度消耗 Token', 116, 292);
  ctx.font = `400 66px ${PX_FONT}`;
  ctx.fillStyle = '#F5BC38';
  fillBoldPx(tokenText, 120, 364, 432);
  ctx.fillStyle = '#2578FF';
  fillBoldPx(tokenText, 116, 360, 432);

  // Mini 36x7 heatmap inside Hero Token card
  const miniGrid = buildMiniHeatmapLevels(data);
  const hmPal = ['#EAF0FB', '#9CC4FF', '#4D97FF', '#1F6FE5', '#F4B820'];
  const cellW = 10;
  const cellH = 10;
  const gap = 2;
  const hmX = 116;
  const hmY = 400;
  for (let c = 0; c < miniGrid.length; c++) {
    for (let r = 0; r < miniGrid[c].length; r++) {
      ctx.fillStyle = hmPal[miniGrid[c][r]] ?? hmPal[0];
      ctx.fillRect(hmX + c * (cellW + gap), hmY + r * (cellH + gap), cellW, cellH);
    }
  }
  ctx.fillStyle = '#828BA8';
  ctx.font = `400 15px ${PX_FONT}`;
  [
    ['1月', 0],
    ['4月', 9],
    ['7月', 18],
    ['10月', 27],
  ].forEach(([lbl, col]) => {
    ctx.fillText(String(lbl), hmX + Number(col) * (cellW + gap), hmY + 7 * (cellH + gap) + 18);
  });

  // Right stacked: Active Days & Streak
  drawTile(592, 256, 236, 134, '#F4F8FE', '#DCE5F4', '#C5D4EC');
  ctx.fillStyle = '#4B5374';
  ctx.font = `400 18px ${PX_FONT}`;
  ctx.fillText('📅 活跃打卡', 614, 290);
  ctx.fillStyle = '#2578FF';
  ctx.font = `400 44px ${PX_FONT}`;
  fillBoldPx(`${S.activeDays} 天`, 614, 344, 192);
  ctx.fillStyle = '#828BA8';
  ctx.font = `400 16px ${PX_FONT}`;
  ctx.fillText(`全年 ${S.modelsTried} 款模型`, 614, 374, 192);

  drawTile(592, 408, 236, 134, '#FFF8E2', '#F2D379', '#E4BC4C');
  ctx.fillStyle = '#8A5B00';
  ctx.font = `400 18px ${PX_FONT}`;
  ctx.fillText('🔥 最长连烧', 614, 442);
  ctx.fillStyle = '#D96620';
  ctx.font = `400 44px ${PX_FONT}`;
  fillBoldPx(`${S.streakDays} 天`, 614, 496, 192);
  ctx.fillStyle = '#8A5B00';
  ctx.font = `400 16px ${PX_FONT}`;
  ctx.fillText('连续不断电', 614, 526, 192);

  // 6. Bento Row 2: Left Cost + Sessions | Right Top Agent Showcase
  drawTile(92, 562, 236, 132, '#F4F8FE', '#DCE5F4', '#C5D4EC');
  ctx.fillStyle = '#4B5374';
  ctx.font = `400 18px ${PX_FONT}`;
  ctx.fillText('💰 算力估值', 114, 596);
  ctx.fillStyle = '#1D203B';
  ctx.font = `400 40px ${PX_FONT}`;
  fillBoldPx(formatUsd(S.apiUsd), 114, 648, 192);
  ctx.fillStyle = '#828BA8';
  ctx.font = `400 16px ${PX_FONT}`;
  ctx.fillText(`${rateLabel} ${S.shareRate}%`, 114, 678, 192);

  drawTile(92, 712, 236, 132, '#F4F8FE', '#DCE5F4', '#C5D4EC');
  ctx.fillStyle = '#4B5374';
  ctx.font = `400 18px ${PX_FONT}`;
  ctx.fillText('💬 AI 会话', 114, 746);
  ctx.fillStyle = '#2578FF';
  ctx.font = `400 40px ${PX_FONT}`;
  fillBoldPx(`${S.sessions.toLocaleString()} 次`, 114, 798, 192);
  ctx.fillStyle = '#828BA8';
  ctx.font = `400 16px ${PX_FONT}`;
  ctx.fillText('全年高频协作', 114, 828, 192);

  // Right wide: Top Agent Showcase
  const topAgent = data.agents[0] ?? { id: 'ai', name: 'AI Agent', share: 100, icon: '#ico-juejin' };
  drawTile(348, 562, 480, 282, '#FFFFFF', '#B9D4FF', '#95BCFF');
  ctx.fillStyle = '#4B5374';
  ctx.font = `400 20px ${PX_FONT}`;
  ctx.fillText('🤖 本命搭子 · 主力 Agent', 372, 598);
  ctx.fillStyle = '#2578FF';
  ctx.font = `400 54px ${PX_FONT}`;
  fillBoldPx(topAgent.name, 372, 668, 432);
  ctx.fillStyle = '#4B5374';
  ctx.font = `400 20px ${PX_FONT}`;
  const agentSub = data.leadingModel
    ? `占比 ${topAgent.share}% · 主力模型 ${data.leadingModel}`
    : `占比 ${topAgent.share}%`;
  ctx.fillText(agentSub, 372, 708, 432);

  // Agent stacked bar
  const barX = 372;
  const barY = 730;
  const barW = 432;
  const barH = 22;
  const pxAgentCols = ['#334672', '#D97757', '#2578FF', '#8D9EBC'];
  ctx.fillStyle = '#E8EEF8';
  rrect(barX, barY, barW, barH, 5);
  ctx.fill();
  drawSegmentedBar(ctx, data.agents, barX + 3, barY + 3, barW - 6, barH - 6, 3, 3, pxAgentCols);

  // Agent legend rows (2x2)
  data.agents.slice(0, 4).forEach((a, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const lx = 372 + col * 218;
    const ly = 786 + row * 32;
    ctx.fillStyle = pxAgentCols[i % pxAgentCols.length];
    ctx.fillRect(lx, ly - 12, 12, 12);
    ctx.fillStyle = '#1D203B';
    ctx.font = `400 18px ${PX_FONT}`;
    ctx.fillText(`${a.name} ${a.share}%`, lx + 18, ly, 190);
  });

  // 7. Bento Row 3: Midnight & Peak Strip
  drawTile(92, 864, 736, 94, '#1E2A4A', '#364B80', '#141D36');
  ctx.fillStyle = '#FFD64D';
  ctx.font = `400 20px ${PX_FONT}`;
  ctx.fillText(`🌙 ${S.lateDate} 最晚收工`, 118, 902, 320);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `400 32px ${PX_FONT}`;
  fillBoldPx(S.lateTime, 118, 942, 320);

  ctx.fillStyle = '#8FA7D9';
  ctx.font = `400 20px ${PX_FONT}`;
  ctx.textAlign = 'right';
  ctx.fillText(`🏆 单日峰值 · ${S.peakLabel}`, 804, 902, 340);
  ctx.fillStyle = '#FFD64D';
  ctx.font = `400 30px ${PX_FONT}`;
  fillBoldPx(`${peakText} Token`, 804, 942, 340);
  ctx.textAlign = 'left';

  // 8. Pixel grass floor divider
  const grassY = 984;
  for (let x = 92; x < 828; x += 36) {
    const w = Math.min(36, 828 - x);
    ctx.fillStyle = ((x - 92) / 36) % 2 === 0 ? '#52C28E' : '#3EAD79';
    ctx.fillRect(x, grassY, w, 12);
  }
  ctx.fillStyle = '#2D8A5F';
  ctx.fillRect(92, grassY + 12, 736, 4);

  // 9. Pixel QR Share Dock
  drawTile(92, 1024, 736, 226, '#F5F9FF', '#C8DAFA', '#B3CCFA');
  ctx.fillStyle = '#1D203B';
  ctx.font = `400 30px ${PX_FONT}`;
  fillBoldPx(data.share.ctaTitle, 126, 1084, 450);

  ctx.fillStyle = '#4B5374';
  ctx.font = `400 20px ${PX_FONT}`;
  const subLines = splitCtaSubLines(data.share.ctaSub);
  if (subLines.length >= 2) {
    ctx.fillText(subLines[0], 126, 1122, 450);
    ctx.fillText(subLines[1], 126, 1150, 450);
  } else {
    ctx.fillText(subLines[0] ?? '', 126, 1130, 450);
  }

  ctx.font = `400 22px ${PX_FONT}`;
  const urlW = Math.min(430, ctx.measureText(data.share.displayUrl).width + 36);
  ctx.fillStyle = '#E4BC4C';
  rrect(126, 1184, urlW, 44, 8);
  ctx.fill();
  ctx.fillStyle = '#FFF5D1';
  rrect(126, 1180, urlW, 44, 8);
  ctx.fill();
  ctx.fillStyle = '#5A3B00';
  fillBoldPx(data.share.displayUrl, 144, 1210, urlW - 36);

  // Crisp ISO Pixel QR Code + centered Juejin logo
  const mat = buildQrMatrix(data.share.url);
  const qSize = 192;
  const qx = 604;
  const qy = 1041;
  const pad = 12;
  ctx.fillStyle = '#FFFFFF';
  rrect(qx, qy, qSize, qSize, 10);
  ctx.fill();
  ctx.strokeStyle = '#CBD6E8';
  ctx.lineWidth = 4;
  rrect(qx, qy, qSize, qSize, 10);
  ctx.stroke();

  const cell = (qSize - pad * 2) / mat.length;
  for (let r = 0; r < mat.length; r++) {
    for (let c = 0; c < mat.length; c++) {
      if (!mat[r][c]) continue;
      const isF = (c < 7 && r < 7) || (c >= mat.length - 7 && r < 7) || (c < 7 && r >= mat.length - 7);
      ctx.fillStyle = isF ? '#2578FF' : '#243356';
      ctx.fillRect(qx + pad + c * cell, qy + pad + r * cell, Math.ceil(cell), Math.ceil(cell));
    }
  }
  const logoFrame = 40;
  const lx = qx + (qSize - logoFrame) / 2;
  const ly = qy + (qSize - logoFrame) / 2;
  ctx.fillStyle = '#FFFFFF';
  rrect(lx, ly, logoFrame, logoFrame, 8);
  ctx.fill();
  drawJuejinBadge(ctx, lx + 5, ly + 5, logoFrame - 10, 6, '#2578FF');

  return cv;
}

export function renderClayPosterCanvas(
  data: AnnualReportData,
  persona: Persona,
  rateLabel: string,
): HTMLCanvasElement {
  const S = data.summary;
  const DPR = 2;
  const W = 920;
  const H = 1270;
  const cv = document.createElement('canvas');
  cv.width = W * DPR;
  cv.height = H * DPR;
  const ctx = cv.getContext('2d');
  if (!ctx) return cv;
  ctx.scale(DPR, DPR);

  const rrect = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  };

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#EAF2FF');
  bg.addColorStop(0.55, '#F8FAFE');
  bg.addColorStop(1, '#FFF4E6');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Main Clay card frame
  ctx.fillStyle = '#D7E3F6';
  rrect(56, 62, 808, 1148, 36);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  rrect(56, 52, 808, 1148, 36);
  ctx.fill();

  const drawClayTile = (x: number, y: number, w: number, h: number, fill: string, shadow: string) => {
    ctx.fillStyle = shadow;
    rrect(x, y + 6, w, h, 24);
    ctx.fill();
    ctx.fillStyle = fill;
    rrect(x, y, w, h, 24);
    ctx.fill();
  };

  // Header
  drawJuejinBadge(ctx, 96, 94, 52, 16, '#2B84FF');
  ctx.font = 'bold 22px PingFang SC, sans-serif';
  const badgeW = Math.min(340, ctx.measureText(`🏆 ${persona.short}`).width + 44);
  ctx.fillStyle = '#FFF4CC';
  rrect(824 - badgeW, 96, badgeW, 46, 23);
  ctx.fill();
  ctx.fillStyle = '#6E4900';
  ctx.textAlign = 'center';
  ctx.fillText(`🏆 ${persona.short}`, 824 - badgeW / 2, 127, badgeW - 24);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#1F2A44';
  ctx.font = 'bold 34px DIN Alternate, Bahnschrift, PingFang SC, sans-serif';
  ctx.fillText(`@${data.user.handle} · ${data.user.year}`, 166, 130, Math.max(160, 824 - badgeW - 182));

  // Bento Row 1: Left Hero Token + Mini Heatmap | Right Active + Streak
  const tokenText = splitTokenDisplay(S.totalTokens).formatted;
  const peakText = splitTokenDisplay(S.peakTokens).formatted;
  drawClayTile(96, 172, 476, 290, '#F5F9FF', '#DCE6F7');
  ctx.fillStyle = '#5A6885';
  ctx.font = 'bold 20px PingFang SC, sans-serif';
  ctx.fillText('⚡ 一共烧掉', 122, 212);
  ctx.fillStyle = '#2B84FF';
  ctx.font = 'bold 74px DIN Alternate, Bahnschrift, sans-serif';
  const tokenW = Math.min(350, ctx.measureText(tokenText).width);
  ctx.fillText(tokenText, 122, 290, 350);
  ctx.fillStyle = '#5A6885';
  ctx.font = 'bold 20px PingFang SC, sans-serif';
  ctx.fillText('Token', 124 + tokenW + 10, 290);

  const miniGrid = buildMiniHeatmapLevels(data);
  const hmPal = ['#E6EEFB', '#9DC6FF', '#4D97FF', '#1F6FE5', '#FFD245'];
  const cellW = 10;
  const cellH = 10;
  const gap = 2;
  const hmX = 122;
  const hmY = 324;
  for (let c = 0; c < miniGrid.length; c++) {
    for (let r = 0; r < miniGrid[c].length; r++) {
      ctx.fillStyle = hmPal[miniGrid[c][r]] ?? hmPal[0];
      rrect(hmX + c * (cellW + gap), hmY + r * (cellH + gap), cellW, cellH, 3);
      ctx.fill();
    }
  }
  ctx.fillStyle = '#8E9BB5';
  ctx.font = 'bold 14px DIN Alternate, PingFang SC, sans-serif';
  [
    ['1月', 0],
    ['4月', 9],
    ['7月', 18],
    ['10月', 27],
  ].forEach(([lbl, col]) => {
    ctx.fillText(String(lbl), hmX + Number(col) * (cellW + gap), hmY + 7 * (cellH + gap) + 18);
  });

  drawClayTile(592, 172, 232, 136, '#F4F8FF', '#DCE6F7');
  ctx.fillStyle = '#5A6885';
  ctx.font = 'bold 18px PingFang SC, sans-serif';
  ctx.fillText('📅 累计活跃', 616, 208);
  ctx.fillStyle = '#2B84FF';
  ctx.font = 'bold 46px DIN Alternate, Bahnschrift, sans-serif';
  ctx.fillText(`${S.activeDays} 天`, 616, 262, 184);
  ctx.fillStyle = '#8E9BB5';
  ctx.font = 'bold 16px PingFang SC, sans-serif';
  ctx.fillText(`全年 ${S.modelsTried} 款模型`, 616, 292, 184);

  drawClayTile(592, 326, 232, 136, '#FFF7DF', '#E8C143');
  ctx.fillStyle = '#8A5B00';
  ctx.font = 'bold 18px PingFang SC, sans-serif';
  ctx.fillText('🔥 最长连烧', 616, 362);
  ctx.fillStyle = '#D96620';
  ctx.font = 'bold 46px DIN Alternate, Bahnschrift, sans-serif';
  ctx.fillText(`${S.streakDays} 天`, 616, 416, 184);
  ctx.fillStyle = '#8A5B00';
  ctx.font = 'bold 16px PingFang SC, sans-serif';
  ctx.fillText('持续交付不停歇', 616, 446, 184);

  // Bento Row 2: Left Cost + Sessions | Right Top Agent
  drawClayTile(96, 484, 232, 136, '#F4F8FF', '#DCE6F7');
  ctx.fillStyle = '#5A6885';
  ctx.font = 'bold 18px PingFang SC, sans-serif';
  ctx.fillText('💰 算力估值', 120, 520);
  ctx.fillStyle = '#1F2A44';
  ctx.font = 'bold 42px DIN Alternate, Bahnschrift, sans-serif';
  ctx.fillText(formatUsd(S.apiUsd), 120, 574, 184);
  ctx.fillStyle = '#8E9BB5';
  ctx.font = 'bold 16px PingFang SC, sans-serif';
  ctx.fillText(`${rateLabel} ${S.shareRate}%`, 120, 604, 184);

  drawClayTile(96, 638, 232, 136, '#F4F8FF', '#DCE6F7');
  ctx.fillStyle = '#5A6885';
  ctx.font = 'bold 18px PingFang SC, sans-serif';
  ctx.fillText('💬 AI 对话', 120, 674);
  ctx.fillStyle = '#2B84FF';
  ctx.font = 'bold 42px DIN Alternate, Bahnschrift, sans-serif';
  ctx.fillText(`${S.sessions.toLocaleString()} 次`, 120, 728, 184);
  ctx.fillStyle = '#8E9BB5';
  ctx.font = 'bold 16px PingFang SC, sans-serif';
  ctx.fillText('全年狂开会话', 120, 758, 184);

  const topAgent = data.agents[0] ?? { id: 'ai', name: 'AI Agent', share: 100, icon: '#ico-juejin' };
  drawClayTile(348, 484, 476, 290, '#F5F9FF', '#C9DCFA');
  ctx.fillStyle = '#5A6885';
  ctx.font = 'bold 20px PingFang SC, sans-serif';
  ctx.fillText('🤖 本命搭子 · 主力 Agent', 376, 524);
  ctx.fillStyle = '#2B84FF';
  ctx.font = 'bold 58px DIN Alternate, Bahnschrift, sans-serif';
  ctx.fillText(topAgent.name, 376, 594, 420);
  ctx.fillStyle = '#5A6885';
  ctx.font = 'bold 19px PingFang SC, sans-serif';
  const clayAgentSub = data.leadingModel
    ? `主力占比 ${topAgent.share}% · 主力模型 ${data.leadingModel}`
    : `主力占比 ${topAgent.share}%`;
  ctx.fillText(clayAgentSub, 376, 634, 420);

  const aCols = ['#2B3650', '#D97757', '#2B84FF', '#B2BDD2'];
  drawSegmentedBar(ctx, data.agents, 376, 658, 420, 22, 11, 6, aCols);

  data.agents.slice(0, 4).forEach((a, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const lx = 376 + col * 212;
    const ly = 716 + row * 32;
    ctx.fillStyle = aCols[i % aCols.length];
    ctx.beginPath();
    ctx.arc(lx + 6, ly - 6, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1F2A44';
    ctx.font = 'bold 18px DIN Alternate, PingFang SC, sans-serif';
    ctx.fillText(`${a.name} ${a.share}%`, lx + 20, ly, 186);
  });

  // Bento Row 3: Midnight & Peak Strip
  drawClayTile(96, 796, 728, 102, '#1C2948', '#0F172B');
  ctx.fillStyle = '#FFD44D';
  ctx.font = 'bold 19px PingFang SC, sans-serif';
  ctx.fillText(`🌙 ${S.lateDate} 最晚收工`, 124, 836, 320);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 34px DIN Alternate, Bahnschrift, sans-serif';
  ctx.fillText(S.lateTime, 124, 878, 320);

  ctx.fillStyle = '#9FB2D9';
  ctx.font = 'bold 19px PingFang SC, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`🏆 单日峰值 · ${S.peakLabel}`, 796, 836, 340);
  ctx.fillStyle = '#FFD44D';
  ctx.font = 'bold 32px DIN Alternate, Bahnschrift, sans-serif';
  ctx.fillText(`${peakText} Token`, 796, 878, 340);
  ctx.textAlign = 'left';

  // QR Share Dock
  drawClayTile(96, 926, 728, 226, '#F2F7FF', '#DCE6F7');
  ctx.fillStyle = '#1F2A44';
  ctx.font = 'bold 34px PingFang SC, sans-serif';
  ctx.fillText(data.share.ctaTitle, 134, 988, 440);
  ctx.fillStyle = '#5A6885';
  ctx.font = 'bold 21px PingFang SC, sans-serif';
  const claySubLines = splitCtaSubLines(data.share.ctaSub);
  if (claySubLines.length >= 2) {
    ctx.fillText(claySubLines[0], 134, 1026, 440);
    ctx.fillText(claySubLines[1], 134, 1054, 440);
  } else {
    ctx.fillText(claySubLines[0] ?? '', 134, 1034, 440);
  }

  ctx.font = 'bold 22px DIN Alternate, PingFang SC, sans-serif';
  const clayUrlW = Math.min(410, ctx.measureText(data.share.displayUrl).width + 44);
  ctx.fillStyle = '#FFFFFF';
  rrect(134, 1078, clayUrlW, 46, 23);
  ctx.fill();
  ctx.fillStyle = '#2B84FF';
  ctx.fillText(data.share.displayUrl, 156, 1109, clayUrlW - 44);

  const mat = buildQrMatrix(data.share.url);
  const qSize = 192;
  const qx = 598;
  const qy = 943;
  const pad = 12;
  ctx.fillStyle = '#FFFFFF';
  rrect(qx, qy, qSize, qSize, 20);
  ctx.fill();
  const cell = (qSize - pad * 2) / mat.length;
  for (let r = 0; r < mat.length; r++) {
    for (let c = 0; c < mat.length; c++) {
      if (!mat[r][c]) continue;
      const isF = (c < 7 && r < 7) || (c >= mat.length - 7 && r < 7) || (c < 7 && r >= mat.length - 7);
      ctx.fillStyle = isF ? '#2B84FF' : '#1F2A44';
      ctx.fillRect(qx + pad + c * cell, qy + pad + r * cell, Math.ceil(cell), Math.ceil(cell));
    }
  }
  const logoFrame = 40;
  const lx = qx + (qSize - logoFrame) / 2;
  const ly = qy + (qSize - logoFrame) / 2;
  ctx.fillStyle = '#FFFFFF';
  rrect(lx, ly, logoFrame, logoFrame, 10);
  ctx.fill();
  drawJuejinBadge(ctx, lx + 5, ly + 5, logoFrame - 10, 8, '#2B84FF');

  return cv;
}

async function renderAnnualPosterBlob(
  theme: 'pixel' | 'clay',
  data: AnnualReportData,
  persona: Persona,
  rateLabel: string,
): Promise<Blob> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }
  const canvas =
    theme === 'pixel'
      ? renderPixelPosterCanvas(data, persona, rateLabel)
      : renderClayPosterCanvas(data, persona, rateLabel);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('生成分享图片失败');
  return blob;
}

export async function saveAnnualPoster(
  theme: 'pixel' | 'clay',
  data: AnnualReportData,
  persona: Persona,
  rateLabel: string,
  filename: string,
) {
  downloadShareCardPng(await renderAnnualPosterBlob(theme, data, persona, rateLabel), filename);
}

export async function copyAnnualPoster(
  theme: 'pixel' | 'clay',
  data: AnnualReportData,
  persona: Persona,
  rateLabel: string,
  fallbackText: string,
) {
  try {
    const image = renderAnnualPosterBlob(theme, data, persona, rateLabel);
    await Promise.all([copyShareCardPng(image), image]);
    return 'image';
  } catch {
    try {
      await navigator.clipboard.writeText(fallbackText);
      return 'text';
    } catch {
      return 'error';
    }
  }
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
