import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  IconBolt,
  IconCalendarStats,
  IconCoin,
  IconCpu,
  IconFlame,
  IconMessageDots,
  IconMoonStars,
  IconTrophy,
} from '@tabler/icons-react';
import { ProviderIcon, hasProviderIcon } from '@/components/ProviderIcon';
import { copyShareCardPng } from '@/lib/share-card-image';
import {
  buildQrMatrix,
  formatUsd,
  splitTokenDisplay,
  type AnnualAgent,
  type AnnualReportData,
  type Persona,
} from './catalog';
import {
  AnnualSprites,
  buildMiniHeatmapLevels,
  PxBoltIcon,
  PxCalendarIcon,
  PxChatIcon,
  PxCoinIcon,
  PxCpuIcon,
  PxFlameIcon,
  PxMoonIcon,
  PxTrophyIcon,
} from './shared';

type Theme = 'pixel' | 'clay';
type IconName = 'bolt' | 'calendar' | 'flame' | 'coin' | 'chat' | 'cpu' | 'moon' | 'trophy';
type Ctx = CanvasRenderingContext2D;

interface PosterAssets {
  icons: Partial<Record<IconName, HTMLImageElement>>;
  pet: HTMLImageElement | null;
  agent: HTMLImageElement | null;
}

const DPR = 2;
const ICON_RASTER = 64;
const PIXEL_FONT =
  "'Fusion Pixel 12px Proportional SC', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif";
const JUEJIN_LOGO_PATH =
  'm12 14.316 7.454-5.88-2.022-1.625L12 11.1l-.004.003-5.432-4.288-2.02 1.624 7.452 5.88Zm0-7.247 2.89-2.298L12 2.453l-.004-.005-2.884 2.318 2.884 2.3Zm0 11.266-.005.002-9.975-7.87L0 12.088l.194.156 11.803 9.308 7.463-5.885L24 12.085l-2.023-1.624Z';

const ICONS: Record<Theme, Record<IconName, ReactElement>> = {
  pixel: {
    bolt: <PxBoltIcon size={ICON_RASTER} />,
    calendar: <PxCalendarIcon size={ICON_RASTER} />,
    flame: <PxFlameIcon size={ICON_RASTER} />,
    coin: <PxCoinIcon size={ICON_RASTER} />,
    chat: <PxChatIcon size={ICON_RASTER} />,
    cpu: <PxCpuIcon size={ICON_RASTER} />,
    moon: <PxMoonIcon size={ICON_RASTER} />,
    trophy: <PxTrophyIcon size={ICON_RASTER} />,
  },
  clay: {
    bolt: <IconBolt size={ICON_RASTER} stroke={2.4} />,
    calendar: <IconCalendarStats size={ICON_RASTER} stroke={2.2} />,
    flame: <IconFlame size={ICON_RASTER} stroke={2.2} />,
    coin: <IconCoin size={ICON_RASTER} stroke={2.2} />,
    chat: <IconMessageDots size={ICON_RASTER} stroke={2.2} />,
    cpu: <IconCpu size={ICON_RASTER} stroke={2.2} />,
    moon: <IconMoonStars size={ICON_RASTER} stroke={2.2} />,
    trophy: <IconTrophy size={ICON_RASTER} stroke={2.4} />,
  },
};

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    // Cross-origin assets without CORS fail to load instead of tainting the canvas.
    if (/^https?:/i.test(src) && new URL(src, location.href).origin !== location.origin) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function renderToMarkup(element: ReactElement) {
  const host = document.createElement('div');
  const root = createRoot(host);
  flushSync(() => root.render(element));
  const markup = host.innerHTML;
  root.unmount();
  return markup;
}

function svgImage(markup: string) {
  const svg = markup.includes('xmlns=') ? markup : markup.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
  return loadImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
}

function topAgentProvider(agent: AnnualAgent | undefined) {
  if (!agent || agent.id === 'other' || agent.name === '其他') return null;
  if (hasProviderIcon(agent.id)) return agent.id;
  if (hasProviderIcon(agent.name)) return agent.name;
  return null;
}

async function loadPosterAssets(theme: Theme, data: AnnualReportData, persona: Persona): Promise<PosterAssets> {
  const names = Object.keys(ICONS[theme]) as IconName[];
  const iconImages = await Promise.all(names.map((name) => svgImage(renderToMarkup(ICONS[theme][name]))));

  const pet =
    theme === 'pixel'
      ? svgImage(
          renderToMarkup(
            <svg width={ICON_RASTER * 2} height={ICON_RASTER * 2} shapeRendering="crispEdges">
              <AnnualSprites theme="pixel" prefix="cv-" />
              <use href={`#cv-${persona.pet.slice(1)}`} />
            </svg>,
          ),
        )
      : Promise.resolve(null);

  const provider = topAgentProvider(data.agents[0]);
  let agent: Promise<HTMLImageElement | null> = Promise.resolve(null);
  if (provider) {
    const host = document.createElement('div');
    host.innerHTML = renderToMarkup(<ProviderIcon provider={provider} size={ICON_RASTER * 2} onLightBackground />);
    const src = host.querySelector('img')?.getAttribute('src');
    const svg = host.querySelector('svg');
    agent = src ? loadImage(src) : svg ? svgImage(svg.outerHTML) : agent;
  }

  const icons: PosterAssets['icons'] = {};
  names.forEach((name, i) => {
    const img = iconImages[i];
    if (img) icons[name] = img;
  });
  return { icons, pet: await pet, agent: await agent };
}

async function waitForFonts(theme: Theme) {
  if (typeof document === 'undefined' || !document.fonts) return;
  if (theme === 'pixel') {
    await document.fonts.load(`24px ${PIXEL_FONT}`, '稀土掘金 SAVE 2026').catch(() => undefined);
  }
  await document.fonts.ready;
}

function roundRectPath(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

/** Ellipsize instead of letting `fillText(maxWidth)` squash glyphs horizontally. */
function fitText(ctx: Ctx, text: string, maxWidth?: number) {
  if (maxWidth === undefined || ctx.measureText(text).width <= maxWidth) return text;
  const chars = Array.from(text);
  while (chars.length && ctx.measureText(chars.join('') + '…').width > maxWidth) chars.pop();
  return chars.join('') + '…';
}

function createPosterCanvas(width: number, height: number): [HTMLCanvasElement, Ctx] {
  const cv = document.createElement('canvas');
  cv.width = width * DPR;
  cv.height = height * DPR;
  const ctx = cv.getContext('2d');
  if (!ctx) throw new Error('生成分享图片失败');
  ctx.scale(DPR, DPR);
  return [cv, ctx];
}

function drawJuejinBadge(ctx: Ctx, x: number, y: number, size: number, radius: number, bgColor: string) {
  ctx.save();
  ctx.fillStyle = bgColor;
  roundRectPath(ctx, x, y, size, size, radius);
  ctx.fill();
  ctx.translate(x + size * 0.1, y + size * 0.1);
  ctx.scale((size * 0.8) / 24, (size * 0.8) / 24);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill(new Path2D(JUEJIN_LOGO_PATH));
  ctx.restore();
}

function drawTinted(ctx: Ctx, img: HTMLImageElement | undefined, color: string, x: number, y: number, size: number) {
  if (!img) return;
  const px = Math.ceil(size * DPR);
  const off = document.createElement('canvas');
  off.width = px;
  off.height = px;
  const o = off.getContext('2d');
  if (!o) return;
  o.drawImage(img, 0, 0, px, px);
  o.globalCompositeOperation = 'source-in';
  o.fillStyle = color;
  o.fillRect(0, 0, px, px);
  ctx.drawImage(off, x, y, size, size);
}

function drawSegmentedBar(
  ctx: Ctx,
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
    roundRectPath(ctx, curX, y, segW, height, radius);
    ctx.fill();
    curX += segW + gap;
  });
}

function drawQr(
  ctx: Ctx,
  url: string,
  qx: number,
  qy: number,
  opts: { radius: number; fg: string; accent: string; border?: string; logoRadius: number },
) {
  const qSize = 192;
  const pad = 12;
  ctx.fillStyle = '#FFFFFF';
  roundRectPath(ctx, qx, qy, qSize, qSize, opts.radius);
  ctx.fill();
  if (opts.border) {
    ctx.strokeStyle = opts.border;
    ctx.lineWidth = 4;
    roundRectPath(ctx, qx, qy, qSize, qSize, opts.radius);
    ctx.stroke();
  }
  const mat = buildQrMatrix(url);
  const n = mat.length;
  const cell = (qSize - pad * 2) / n;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!mat[r][c]) continue;
      const isFinder = (c < 7 && r < 7) || (c >= n - 7 && r < 7) || (c < 7 && r >= n - 7);
      ctx.fillStyle = isFinder ? opts.accent : opts.fg;
      ctx.fillRect(qx + pad + c * cell, qy + pad + r * cell, Math.ceil(cell), Math.ceil(cell));
    }
  }
  const logoFrame = 40;
  const lx = qx + (qSize - logoFrame) / 2;
  const ly = qy + (qSize - logoFrame) / 2;
  ctx.fillStyle = '#FFFFFF';
  roundRectPath(ctx, lx, ly, logoFrame, logoFrame, opts.logoRadius + 2);
  ctx.fill();
  drawJuejinBadge(ctx, lx + 5, ly + 5, logoFrame - 10, opts.logoRadius, opts.accent);
}

function drawMiniHeatmap(ctx: Ctx, data: AnnualReportData, x: number, y: number, palette: string[], radius: number, labelColor: string, labelFont: string) {
  const grid = buildMiniHeatmapLevels(data);
  const cellSize = 10;
  const gap = 2;
  for (let c = 0; c < grid.length; c++) {
    for (let r = 0; r < grid[c].length; r++) {
      ctx.fillStyle = palette[grid[c][r]] ?? palette[0];
      if (radius) {
        roundRectPath(ctx, x + c * (cellSize + gap), y + r * (cellSize + gap), cellSize, cellSize, radius);
        ctx.fill();
      } else {
        ctx.fillRect(x + c * (cellSize + gap), y + r * (cellSize + gap), cellSize, cellSize);
      }
    }
  }
  ctx.fillStyle = labelColor;
  ctx.font = labelFont;
  ([['1月', 0], ['4月', 9], ['7月', 18], ['10月', 27]] as const).forEach(([label, col]) => {
    ctx.fillText(label, x + col * (cellSize + gap), y + 7 * (cellSize + gap) + 18);
  });
}

function splitCtaSubLines(ctaSub: string): string[] {
  const parts = ctaSub
    .split(/\s*·\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length >= 2 ? [parts[0], parts.slice(1).join(' · ')] : [ctaSub];
}

function keywordLine(data: AnnualReportData) {
  return data.insights?.keywords.length ? data.insights.keywords.join(' · ') : '';
}

function renderPixelPoster(data: AnnualReportData, persona: Persona, rateLabel: string, assets: PosterAssets) {
  const S = data.summary;
  const keywords = keywordLine(data);
  const kw = keywords ? 44 : 0;
  const W = 920;
  const H = 1360 + kw;
  const [cv, ctx] = createPosterCanvas(W, H);
  const rrect = (x: number, y: number, w: number, h: number, r: number) => roundRectPath(ctx, x, y, w, h, r);

  /** Fusion Pixel has a single cut, so bold is faked with a 1px offset. */
  const boldText = (text: string, x: number, y: number, maxWidth?: number) => {
    const fitted = fitText(ctx, text, maxWidth === undefined ? undefined : maxWidth - 1);
    ctx.fillText(fitted, x, y);
    ctx.fillText(fitted, x + 1, y);
  };
  const text = (value: string, x: number, y: number, maxWidth?: number) => {
    ctx.fillText(fitText(ctx, value, maxWidth), x, y);
  };
  const icon = (name: IconName, color: string, x: number, y: number, size: number) => {
    ctx.imageSmoothingEnabled = false;
    drawTinted(ctx, assets.icons[name], color, x, y, size);
    ctx.imageSmoothingEnabled = true;
  };
  const kicker = (name: IconName, color: string, label: string, x: number, y: number, size: number, maxWidth?: number) => {
    icon(name, color, x, y - size + 2, size);
    ctx.fillStyle = color;
    text(label, x + size + 6, y, maxWidth === undefined ? undefined : maxWidth - size - 6);
  };

  const drawTile = (x: number, y: number, w: number, h: number, fill: string, border: string, shadow: string) => {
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

  // Cream pixel-grid backdrop
  ctx.fillStyle = '#FAF6E8';
  ctx.fillRect(0, 0, W, H);
  const bottomGrad = ctx.createLinearGradient(0, H - 220, 0, H);
  bottomGrad.addColorStop(0, 'rgba(227, 219, 198, 0)');
  bottomGrad.addColorStop(1, '#E3DBC6');
  ctx.fillStyle = bottomGrad;
  ctx.fillRect(0, H - 220, W, 220);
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

  // Brand pill + SAVE badge
  ctx.font = `400 24px ${PIXEL_FONT}`;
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
  boldText(brandLabel, 114, 67);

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
  ctx.font = `400 22px ${PIXEL_FONT}`;
  ctx.textAlign = 'center';
  boldText(`SAVE #${data.user.year}`, 770, 66);
  ctx.textAlign = 'left';

  // Gold save cartridge frame
  ctx.fillStyle = '#E4BC4C';
  rrect(60, 118, 816, 1192 + kw, 16);
  ctx.fill();
  ctx.fillStyle = '#FFFDF5';
  rrect(52, 108, 816, 1192 + kw, 16);
  ctx.fill();
  ctx.strokeStyle = '#F2D379';
  ctx.lineWidth = 5;
  rrect(52, 108, 816, 1192 + kw, 16);
  ctx.stroke();

  // Header: pet + handle + persona + rarity
  ctx.fillStyle = '#E6F0FF';
  rrect(92, 144, 88, 88, 12);
  ctx.fill();
  ctx.strokeStyle = '#C3DAFF';
  ctx.lineWidth = 3;
  rrect(92, 144, 88, 88, 12);
  ctx.stroke();
  if (assets.pet) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(assets.pet, 99, 151, 74, 74);
    ctx.imageSmoothingEnabled = true;
  } else {
    drawJuejinBadge(ctx, 106, 158, 60, 10, '#2578FF');
  }

  ctx.font = `400 18px ${PIXEL_FONT}`;
  const rarityW = Math.min(240, ctx.measureText(persona.rarity).width + 28);
  ctx.fillStyle = '#E6F0FF';
  rrect(828 - rarityW, 150, rarityW, 34, 7);
  ctx.fill();
  ctx.fillStyle = '#1852B8';
  ctx.textAlign = 'center';
  text(persona.rarity, 828 - rarityW / 2, 173, rarityW - 16);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#1D203B';
  ctx.font = `400 34px ${PIXEL_FONT}`;
  boldText(`@${data.user.handle}`, 200, 182, Math.max(160, 828 - rarityW - 216));

  ctx.font = `400 22px ${PIXEL_FONT}`;
  const personaW = Math.min(420, ctx.measureText(persona.short).width + 54);
  ctx.fillStyle = '#FFF5D1';
  rrect(200, 196, personaW, 36, 6);
  ctx.fill();
  ctx.strokeStyle = '#F2D379';
  ctx.lineWidth = 2;
  rrect(200, 196, personaW, 36, 6);
  ctx.stroke();
  icon('trophy', '#5A3B00', 212, 205, 18);
  ctx.fillStyle = '#5A3B00';
  boldText(persona.short, 238, 222, personaW - 52);

  if (keywords) {
    ctx.fillStyle = '#1D203B';
    ctx.font = `400 20px ${PIXEL_FONT}`;
    boldText(keywords, 92, 272, 736);
  }

  ctx.save();
  ctx.translate(0, kw);

  // Row 1: token + heatmap | active days + streak
  const tokenText = splitTokenDisplay(S.totalTokens).formatted;
  const peakText = splitTokenDisplay(S.peakTokens).formatted;
  drawTile(92, 256, 480, 286, '#FFFFFF', '#DCE5F4', '#C5D4EC');
  ctx.font = `400 20px ${PIXEL_FONT}`;
  kicker('bolt', '#4B5374', '年度消耗 Token', 116, 292, 18);
  ctx.font = `400 66px ${PIXEL_FONT}`;
  ctx.fillStyle = '#F5BC38';
  boldText(tokenText, 120, 364, 432);
  ctx.fillStyle = '#2578FF';
  boldText(tokenText, 116, 360, 432);
  drawMiniHeatmap(ctx, data, 116, 400, ['#EAF0FB', '#9CC4FF', '#4D97FF', '#1F6FE5', '#F4B820'], 0, '#828BA8', `400 15px ${PIXEL_FONT}`);

  drawTile(592, 256, 236, 134, '#F4F8FE', '#DCE5F4', '#C5D4EC');
  ctx.font = `400 18px ${PIXEL_FONT}`;
  kicker('calendar', '#4B5374', '活跃打卡', 614, 290, 16, 192);
  ctx.fillStyle = '#2578FF';
  ctx.font = `400 44px ${PIXEL_FONT}`;
  boldText(`${S.activeDays} 天`, 614, 344, 192);
  ctx.fillStyle = '#828BA8';
  ctx.font = `400 16px ${PIXEL_FONT}`;
  text(`追新 ${S.modelsTried} 款模型`, 614, 374, 192);

  drawTile(592, 408, 236, 134, '#FFF8E2', '#F2D379', '#E4BC4C');
  ctx.font = `400 18px ${PIXEL_FONT}`;
  kicker('flame', '#8A5B00', '最长连烧', 614, 442, 16, 192);
  ctx.fillStyle = '#D96620';
  ctx.font = `400 44px ${PIXEL_FONT}`;
  boldText(`${S.streakDays} 天`, 614, 496, 192);
  ctx.fillStyle = '#8A5B00';
  ctx.font = `400 16px ${PIXEL_FONT}`;
  text('连续不断电', 614, 526, 192);

  // Row 2: valuation + sessions | top agent
  drawTile(92, 562, 236, 132, '#F4F8FE', '#DCE5F4', '#C5D4EC');
  ctx.font = `400 18px ${PIXEL_FONT}`;
  kicker('coin', '#4B5374', '算力估值', 114, 596, 16, 192);
  ctx.fillStyle = '#1D203B';
  ctx.font = `400 40px ${PIXEL_FONT}`;
  boldText(formatUsd(S.apiUsd), 114, 648, 192);
  ctx.fillStyle = '#828BA8';
  ctx.font = `400 16px ${PIXEL_FONT}`;
  text(`${rateLabel} ${S.shareRate}%`, 114, 678, 192);

  drawTile(92, 712, 236, 132, '#F4F8FE', '#DCE5F4', '#C5D4EC');
  ctx.font = `400 18px ${PIXEL_FONT}`;
  kicker('chat', '#4B5374', 'AI 会话', 114, 746, 16, 192);
  ctx.fillStyle = '#2578FF';
  ctx.font = `400 40px ${PIXEL_FONT}`;
  boldText(`${S.sessions.toLocaleString()} 次`, 114, 798, 192);
  ctx.fillStyle = '#828BA8';
  ctx.font = `400 16px ${PIXEL_FONT}`;
  text('全年高频协作', 114, 828, 192);

  const leadAgent = data.agents[0];
  const topAgent = leadAgent ?? { id: 'ai', name: 'AI Agent', share: 100, icon: '#ico-juejin' };
  drawTile(348, 562, 480, 282, '#FFFFFF', '#B9D4FF', '#95BCFF');
  ctx.font = `400 20px ${PIXEL_FONT}`;
  kicker('cpu', '#4B5374', '本命搭子 · 主力 Agent', 372, 598, 18, 432);
  let agentNameX = 372;
  if (leadAgent) {
    if (assets.agent) ctx.drawImage(assets.agent, 372, 624, 44, 44);
    else drawJuejinBadge(ctx, 372, 624, 44, 8, '#2578FF');
    agentNameX = 428;
  }
  ctx.fillStyle = '#2578FF';
  ctx.font = `400 54px ${PIXEL_FONT}`;
  boldText(topAgent.name, agentNameX, 668, 804 - agentNameX);
  ctx.fillStyle = '#4B5374';
  ctx.font = `400 20px ${PIXEL_FONT}`;
  text(
    data.leadingModel ? `占比 ${topAgent.share}% · 主力模型 ${data.leadingModel}` : `占比 ${topAgent.share}%`,
    372,
    708,
    432,
  );

  const pxAgentCols = ['#334672', '#D97757', '#2578FF', '#8D9EBC'];
  ctx.fillStyle = '#E8EEF8';
  rrect(372, 730, 432, 22, 5);
  ctx.fill();
  drawSegmentedBar(ctx, data.agents, 375, 733, 426, 16, 3, 3, pxAgentCols);
  ctx.font = `400 18px ${PIXEL_FONT}`;
  data.agents.slice(0, 4).forEach((a, i) => {
    const lx = 372 + (i % 2) * 218;
    const ly = 786 + Math.floor(i / 2) * 32;
    ctx.fillStyle = pxAgentCols[i % pxAgentCols.length];
    ctx.fillRect(lx, ly - 12, 12, 12);
    ctx.fillStyle = '#1D203B';
    text(`${a.name} ${a.share}%`, lx + 18, ly, 190);
  });

  // Row 3: latest finish & peak
  drawTile(92, 864, 736, 94, '#1E2A4A', '#364B80', '#141D36');
  ctx.font = `400 20px ${PIXEL_FONT}`;
  kicker('moon', '#FFD64D', `${S.lateDate} 最晚收工`, 118, 902, 18, 320);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `400 32px ${PIXEL_FONT}`;
  boldText(S.lateTime, 118, 942, 320);

  ctx.font = `400 20px ${PIXEL_FONT}`;
  const peakLabel = fitText(ctx, `峰值 ${S.peakLabel}`, 316);
  const peakLabelW = ctx.measureText(peakLabel).width;
  icon('trophy', '#8FA7D9', 804 - peakLabelW - 24, 886, 18);
  ctx.fillStyle = '#8FA7D9';
  ctx.textAlign = 'right';
  ctx.fillText(peakLabel, 804, 902);
  ctx.fillStyle = '#FFD64D';
  ctx.font = `400 30px ${PIXEL_FONT}`;
  boldText(`${peakText} Token`, 804, 942, 340);
  ctx.textAlign = 'left';

  // Grass divider
  const grassY = 984;
  for (let x = 92; x < 828; x += 36) {
    ctx.fillStyle = ((x - 92) / 36) % 2 === 0 ? '#52C28E' : '#3EAD79';
    ctx.fillRect(x, grassY, Math.min(36, 828 - x), 12);
  }
  ctx.fillStyle = '#2D8A5F';
  ctx.fillRect(92, grassY + 12, 736, 4);

  // QR share dock
  drawTile(92, 1024, 736, 226, '#F5F9FF', '#C8DAFA', '#B3CCFA');
  ctx.fillStyle = '#1D203B';
  ctx.font = `400 30px ${PIXEL_FONT}`;
  boldText(data.share.ctaTitle, 126, 1084, 450);
  ctx.fillStyle = '#4B5374';
  ctx.font = `400 20px ${PIXEL_FONT}`;
  const subLines = splitCtaSubLines(data.share.ctaSub);
  if (subLines.length >= 2) {
    text(subLines[0], 126, 1122, 450);
    text(subLines[1], 126, 1150, 450);
  } else {
    text(subLines[0] ?? '', 126, 1130, 450);
  }
  ctx.font = `400 22px ${PIXEL_FONT}`;
  const urlW = Math.min(430, Math.ceil(ctx.measureText(data.share.displayUrl).width) + 38);
  ctx.fillStyle = '#E4BC4C';
  rrect(126, 1184, urlW, 44, 8);
  ctx.fill();
  ctx.fillStyle = '#FFF5D1';
  rrect(126, 1180, urlW, 44, 8);
  ctx.fill();
  ctx.fillStyle = '#5A3B00';
  boldText(data.share.displayUrl, 144, 1210, urlW - 34);
  drawQr(ctx, data.share.url, 604, 1041, { radius: 10, fg: '#243356', accent: '#2578FF', border: '#CBD6E8', logoRadius: 6 });

  ctx.restore();
  return cv;
}

function renderClayPoster(data: AnnualReportData, persona: Persona, rateLabel: string, assets: PosterAssets) {
  const S = data.summary;
  const keywords = keywordLine(data);
  const kw = keywords ? 44 : 0;
  const W = 920;
  const H = 1270 + kw;
  const [cv, ctx] = createPosterCanvas(W, H);
  const rrect = (x: number, y: number, w: number, h: number, r: number) => roundRectPath(ctx, x, y, w, h, r);
  const text = (value: string, x: number, y: number, maxWidth?: number) => {
    ctx.fillText(fitText(ctx, value, maxWidth), x, y);
  };
  const icon = (name: IconName, color: string, x: number, y: number, size: number) =>
    drawTinted(ctx, assets.icons[name], color, x, y, size);
  const kicker = (name: IconName, color: string, label: string, x: number, y: number, size: number, maxWidth?: number) => {
    icon(name, color, x, y - size + 2, size);
    ctx.fillStyle = color;
    text(label, x + size + 6, y, maxWidth === undefined ? undefined : maxWidth - size - 6);
  };
  const drawClayTile = (x: number, y: number, w: number, h: number, fill: string, shadow: string) => {
    ctx.fillStyle = shadow;
    rrect(x, y + 6, w, h, 24);
    ctx.fill();
    ctx.fillStyle = fill;
    rrect(x, y, w, h, 24);
    ctx.fill();
  };

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#EAF2FF');
  bg.addColorStop(0.55, '#F8FAFE');
  bg.addColorStop(1, '#FFF4E6');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = '#D7E3F6';
  rrect(56, 62, 808, 1148 + kw, 36);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  rrect(56, 52, 808, 1148 + kw, 36);
  ctx.fill();

  // Header
  drawJuejinBadge(ctx, 96, 94, 52, 16, '#2B84FF');
  ctx.font = 'bold 22px PingFang SC, sans-serif';
  const badgeW = Math.min(340, ctx.measureText(persona.short).width + 70);
  const badgeX = 824 - badgeW;
  ctx.fillStyle = '#FFF4CC';
  rrect(badgeX, 96, badgeW, 46, 23);
  ctx.fill();
  icon('trophy', '#6E4900', badgeX + 20, 110, 18);
  ctx.fillStyle = '#6E4900';
  text(persona.short, badgeX + 44, 127, badgeW - 64);

  ctx.fillStyle = '#1F2A44';
  ctx.font = 'bold 34px DIN Alternate, Bahnschrift, PingFang SC, sans-serif';
  text(`@${data.user.handle} · ${data.user.year}`, 166, 130, Math.max(160, badgeX - 182));

  if (keywords) {
    ctx.fillStyle = '#1F2A44';
    ctx.font = 'bold 20px PingFang SC, sans-serif';
    text(keywords, 96, 186, 728);
  }

  ctx.save();
  ctx.translate(0, kw);

  // Row 1: token + heatmap | active days + streak
  const tokenText = splitTokenDisplay(S.totalTokens).formatted;
  const peakText = splitTokenDisplay(S.peakTokens).formatted;
  drawClayTile(96, 172, 476, 290, '#F5F9FF', '#DCE6F7');
  ctx.font = 'bold 20px PingFang SC, sans-serif';
  kicker('bolt', '#5A6885', '一共烧掉', 122, 212, 18);
  ctx.fillStyle = '#2B84FF';
  ctx.font = 'bold 74px DIN Alternate, Bahnschrift, sans-serif';
  const fittedToken = fitText(ctx, tokenText, 350);
  ctx.fillText(fittedToken, 122, 290);
  const tokenW = ctx.measureText(fittedToken).width;
  ctx.fillStyle = '#5A6885';
  ctx.font = 'bold 20px PingFang SC, sans-serif';
  ctx.fillText('Token', 124 + tokenW + 10, 290);
  drawMiniHeatmap(ctx, data, 122, 324, ['#E6EEFB', '#9DC6FF', '#4D97FF', '#1F6FE5', '#FFD245'], 3, '#8E9BB5', 'bold 14px DIN Alternate, PingFang SC, sans-serif');

  drawClayTile(592, 172, 232, 136, '#F4F8FF', '#DCE6F7');
  ctx.font = 'bold 18px PingFang SC, sans-serif';
  kicker('calendar', '#5A6885', '累计活跃', 616, 208, 16, 184);
  ctx.fillStyle = '#2B84FF';
  ctx.font = 'bold 46px DIN Alternate, Bahnschrift, sans-serif';
  text(`${S.activeDays} 天`, 616, 262, 184);
  ctx.fillStyle = '#8E9BB5';
  ctx.font = 'bold 16px PingFang SC, sans-serif';
  text(`追新 ${S.modelsTried} 款模型`, 616, 292, 184);

  drawClayTile(592, 326, 232, 136, '#FFF7DF', '#E8C143');
  ctx.font = 'bold 18px PingFang SC, sans-serif';
  kicker('flame', '#8A5B00', '最长连烧', 616, 362, 16, 184);
  ctx.fillStyle = '#D96620';
  ctx.font = 'bold 46px DIN Alternate, Bahnschrift, sans-serif';
  text(`${S.streakDays} 天`, 616, 416, 184);
  ctx.fillStyle = '#8A5B00';
  ctx.font = 'bold 16px PingFang SC, sans-serif';
  text('持续交付不停歇', 616, 446, 184);

  // Row 2: valuation + sessions | top agent
  drawClayTile(96, 484, 232, 136, '#F4F8FF', '#DCE6F7');
  ctx.font = 'bold 18px PingFang SC, sans-serif';
  kicker('coin', '#5A6885', '算力估值', 120, 520, 16, 184);
  ctx.fillStyle = '#1F2A44';
  ctx.font = 'bold 42px DIN Alternate, Bahnschrift, sans-serif';
  text(formatUsd(S.apiUsd), 120, 574, 184);
  ctx.fillStyle = '#8E9BB5';
  ctx.font = 'bold 16px PingFang SC, sans-serif';
  text(`${rateLabel} ${S.shareRate}%`, 120, 604, 184);

  drawClayTile(96, 638, 232, 136, '#F4F8FF', '#DCE6F7');
  ctx.font = 'bold 18px PingFang SC, sans-serif';
  kicker('chat', '#5A6885', 'AI 会话', 120, 674, 16, 184);
  ctx.fillStyle = '#2B84FF';
  ctx.font = 'bold 42px DIN Alternate, Bahnschrift, sans-serif';
  text(`${S.sessions.toLocaleString()} 次`, 120, 728, 184);
  ctx.fillStyle = '#8E9BB5';
  ctx.font = 'bold 16px PingFang SC, sans-serif';
  text('全年狂开会话', 120, 758, 184);

  const leadAgent = data.agents[0];
  const topAgent = leadAgent ?? { id: 'ai', name: 'AI Agent', share: 100, icon: '#ico-juejin' };
  drawClayTile(348, 484, 476, 290, '#F5F9FF', '#C9DCFA');
  ctx.font = 'bold 20px PingFang SC, sans-serif';
  kicker('cpu', '#5A6885', '本命搭子 · 主力 Agent', 376, 524, 18, 420);
  let agentNameX = 376;
  if (leadAgent) {
    if (assets.agent) ctx.drawImage(assets.agent, 376, 550, 46, 46);
    else drawJuejinBadge(ctx, 376, 550, 46, 12, '#2B84FF');
    agentNameX = 434;
  }
  ctx.fillStyle = '#2B84FF';
  ctx.font = 'bold 58px DIN Alternate, Bahnschrift, sans-serif';
  text(topAgent.name, agentNameX, 594, 796 - agentNameX);
  ctx.fillStyle = '#5A6885';
  ctx.font = 'bold 19px PingFang SC, sans-serif';
  text(
    data.leadingModel ? `主力占比 ${topAgent.share}% · 主力模型 ${data.leadingModel}` : `主力占比 ${topAgent.share}%`,
    376,
    634,
    420,
  );

  const aCols = ['#2B3650', '#D97757', '#2B84FF', '#B2BDD2'];
  drawSegmentedBar(ctx, data.agents, 376, 658, 420, 22, 11, 6, aCols);
  ctx.font = 'bold 18px DIN Alternate, PingFang SC, sans-serif';
  data.agents.slice(0, 4).forEach((a, i) => {
    const lx = 376 + (i % 2) * 212;
    const ly = 716 + Math.floor(i / 2) * 32;
    ctx.fillStyle = aCols[i % aCols.length];
    ctx.beginPath();
    ctx.arc(lx + 6, ly - 6, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1F2A44';
    text(`${a.name} ${a.share}%`, lx + 20, ly, 186);
  });

  // Row 3: latest finish & peak
  drawClayTile(96, 796, 728, 102, '#1C2948', '#0F172B');
  ctx.font = 'bold 19px PingFang SC, sans-serif';
  kicker('moon', '#FFD44D', `${S.lateDate} 最晚收工`, 124, 836, 18, 320);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 34px DIN Alternate, Bahnschrift, sans-serif';
  text(S.lateTime, 124, 878, 320);

  ctx.font = 'bold 19px PingFang SC, sans-serif';
  const peakLabel = fitText(ctx, `峰值 ${S.peakLabel}`, 316);
  const peakLabelW = ctx.measureText(peakLabel).width;
  icon('trophy', '#9FB2D9', 796 - peakLabelW - 24, 820, 18);
  ctx.fillStyle = '#9FB2D9';
  ctx.textAlign = 'right';
  ctx.fillText(peakLabel, 796, 836);
  ctx.fillStyle = '#FFD44D';
  ctx.font = 'bold 32px DIN Alternate, Bahnschrift, sans-serif';
  text(`${peakText} Token`, 796, 878, 340);
  ctx.textAlign = 'left';

  // QR share dock
  drawClayTile(96, 926, 728, 226, '#F2F7FF', '#DCE6F7');
  ctx.fillStyle = '#1F2A44';
  ctx.font = 'bold 34px PingFang SC, sans-serif';
  text(data.share.ctaTitle, 134, 988, 440);
  ctx.fillStyle = '#5A6885';
  ctx.font = 'bold 21px PingFang SC, sans-serif';
  const subLines = splitCtaSubLines(data.share.ctaSub);
  if (subLines.length >= 2) {
    text(subLines[0], 134, 1026, 440);
    text(subLines[1], 134, 1054, 440);
  } else {
    text(subLines[0] ?? '', 134, 1034, 440);
  }
  ctx.font = 'bold 22px DIN Alternate, PingFang SC, sans-serif';
  const urlW = Math.min(410, ctx.measureText(data.share.displayUrl).width + 44);
  ctx.fillStyle = '#FFFFFF';
  rrect(134, 1078, urlW, 46, 23);
  ctx.fill();
  ctx.fillStyle = '#2B84FF';
  text(data.share.displayUrl, 156, 1109, urlW - 44);
  drawQr(ctx, data.share.url, 598, 943, { radius: 20, fg: '#1F2A44', accent: '#2B84FF', logoRadius: 8 });

  ctx.restore();
  return cv;
}

export function isWeChatBrowser(): boolean {
  return typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent);
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, body] = dataUrl.split(',');
  const mime = header.match(/:(.*?);/)?.[1] ?? 'image/png';
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.download = filename;
  anchor.href = url;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function fallbackCopyText(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

async function renderAnnualPosterCanvas(theme: Theme, data: AnnualReportData, persona: Persona, rateLabel: string) {
  const [assets] = await Promise.all([loadPosterAssets(theme, data, persona), waitForFonts(theme)]);
  return theme === 'pixel'
    ? renderPixelPoster(data, persona, rateLabel, assets)
    : renderClayPoster(data, persona, rateLabel, assets);
}

async function renderAnnualPosterBlob(theme: Theme, data: AnnualReportData, persona: Persona, rateLabel: string) {
  const canvas = await renderAnnualPosterCanvas(theme, data, persona, rateLabel);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (blob) return blob;
  return dataUrlToBlob(canvas.toDataURL('image/png'));
}

export type SaveAnnualPosterResult =
  | { mode: 'downloaded' }
  | { mode: 'preview'; dataUrl: string };

export async function saveAnnualPoster(
  theme: Theme,
  data: AnnualReportData,
  persona: Persona,
  rateLabel: string,
  filename: string,
): Promise<SaveAnnualPosterResult> {
  const canvas = await renderAnnualPosterCanvas(theme, data, persona, rateLabel);
  if (isWeChatBrowser()) {
    return { mode: 'preview', dataUrl: canvas.toDataURL('image/png') };
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  triggerBlobDownload(blob ?? dataUrlToBlob(canvas.toDataURL('image/png')), filename);
  return { mode: 'downloaded' };
}

export async function copyAnnualPoster(
  theme: Theme,
  data: AnnualReportData,
  persona: Persona,
  rateLabel: string,
  fallbackText: string,
) {
  try {
    const image = renderAnnualPosterBlob(theme, data, persona, rateLabel);
    // A clipboard may reject the write before image rendering has finished.
    await Promise.all([copyShareCardPng(image), image]);
    return 'image';
  } catch {
    try {
      await navigator.clipboard.writeText(fallbackText);
      return 'text';
    } catch {
      return fallbackCopyText(fallbackText) ? 'text' : 'error';
    }
  }
}
