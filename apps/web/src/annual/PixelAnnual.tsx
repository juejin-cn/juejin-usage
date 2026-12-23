import { createHeatScale } from './heat-scale';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link } from '@tanstack/react-router';
import {
  buildEquivalences,
  formatCompactTokens,
  formatUsd,
  getSlogans,
  hashHandle,
  MEMES_2026,
  PERSONAS,
  splitTokenDisplay,
  type AnnualReportData,
  type SloganPoolName,
} from './catalog';
import { copyAnnualPoster, isWeChatBrowser, saveAnnualPoster } from './poster-canvas';
import {
  ANNUAL_ACTIVITY_SHARE_URL,
  AnnualAgentIcon,
  AnnualSprites,
  buildMiniHeatmapLevels,
  ClayModeIcon,
  ModelShareBar,
  CountUpValue,
  getStagePoint,
  PosterSavePreviewModal,
  PxBoltIcon,
  PxCalendarIcon,
  PxChatIcon,
  PxCoinIcon,
  PxCopyIcon,
  PxCpuIcon,
  PxDownloadIcon,
  PxFlameIcon,
  PxGiftIcon,
  PxMoonIcon,
  PxReplayIcon,
  PxTrophyIcon,
  QrCodeSvg,
  UsageChartIcon,
  VolumeMuteIcon,
  VolumePlayingIcon,
} from './shared';
import './pixel.css';

const SCENE_POOLS: SloganPoolName[] = [
  'timeline',
  'timeline',
  'agents',
  'heat',
  'heat',
  'auto',
  'night',
  'agents',
  'timeline',
];

function cartridgeCols(count: number): 1 | 2 | 3 | 4 {
  if (count <= 1) return 1;
  if (count === 2) return 2;
  if (count === 3 || count === 5 || count === 6 || count === 9) return 3;
  return 4;
}

const PX_COLS = ['#2578FF', '#F4B820', '#27BA84', '#FF7A45', '#7B68EE'];
const BAR_COLORS = ['#334672', '#D97757', '#2578FF', '#8D9EBC'];
const PET_IDS = ['#pet-yoyo', '#pet-hawking', '#pet-click'];
const MELODY = [523.25, 659.25, 783.99, 1046.5, 783.99, 659.25, 587.33, 739.99, 880, 659.25, 523.25, 659.25];
const PENTA = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66];
const STARS: [number, number][] = [
  [16, 12],
  [36, 9],
  [66, 14],
  [85, 18],
  [92, 48],
  [78, 84],
  [52, 16],
];

const HEAT_PAL: [string, string, string][] = [
  ['#EAF0FB', '#DAE4F6', '#C9D7F0'],
  ['#A4CCFF', '#7DB4FF', '#5B9BFF'],
  ['#579BFF', '#2D7DFF', '#1B62DB'],
  ['#2578FF', '#195DD6', '#1248AD'],
  ['#FFE17D', '#F4B820', '#C78D0A'],
];

export function PixelAnnual({
  data,
  initialScene = 0,
  onSceneChange,
  themeUnlocked = false,
  onToggleTheme,
}: {
  data: AnnualReportData;
  initialScene?: number;
  onSceneChange?: (idx: number) => void;
  themeUnlocked?: boolean;
  onToggleTheme?: (fromEasterEgg?: boolean) => void;
}) {
  const S = data.summary;
  const stageRef = useRef<HTMLDivElement>(null);
  const fxRef = useRef<HTMLDivElement>(null);
  const nightCardRef = useRef<HTMLDivElement>(null);
  const rpgAvatarRef = useRef<HTMLDivElement>(null);
  const saveBtnRef = useRef<HTMLButtonElement>(null);
  const runnerPetRef = useRef<SVGSVGElement>(null);

  const [idx, setIdx] = useState(initialScene);
  const idxRef = useRef(initialScene);
  idxRef.current = idx;

  const petTapRef = useRef({ count: 0, lastAt: 0 });
  const logoTapRef = useRef({ count: 0, lastAt: 0 });

  const [soundOn, setSoundOn] = useState(false);
  const soundOnRef = useRef(false);
  const actxRef = useRef<AudioContext | null>(null);
  const stepIdxRef = useRef(0);

  const recordedMonths = useMemo(
    () => data.monthlyModels.flatMap((month, i) => data.monthlyTokensM[i] > 0 || month.models.some(name => name !== '—') ? [i] : []),
    [data],
  );
  const [activeMonth, setActiveMonth] = useState(recordedMonths[0] ?? 0);
  const [monthPinned, setMonthPinned] = useState(false);
  const selectMonth = (i: number) => {
    setActiveMonth(i);
    setMonthPinned(true);
  };
  const [pulsedAgent, setPulsedAgent] = useState<number | null>(null);
  const [eqCursor, setEqCursor] = useState(0);
  const totalTok = useMemo(() => splitTokenDisplay(S.totalTokens), [S.totalTokens]);
  const peakTok = useMemo(() => splitTokenDisplay(S.peakTokens), [S.peakTokens]);
  const [heatRead, setHeatRead] = useState(`单日峰值 · ${S.peakLabel} · ${peakTok.formatted} Token`);
  const [litWins, setLitWins] = useState<boolean[]>(() => Array.from({ length: 12 }, (_, i) => i === 5));
  const [activeMeme, setActiveMeme] = useState(0);
  const [copyState, setCopyState] = useState<'idle' | 'image' | 'text'>('idle');
  const isWeChat = useMemo(() => isWeChatBrowser(), []);
  const [posterPreviewUrl, setPosterPreviewUrl] = useState<string | null>(null);
  const posterPreviewRef = useRef<string | null>(null);
  posterPreviewRef.current = posterPreviewUrl;
  const copyBtnRef = useRef<HTMLButtonElement>(null);
  const miniHeatmap = useMemo(() => buildMiniHeatmapLevels(data), [data]);

  const [bonkText, setBonkText] = useState('翻页时小宠自动顶方块，解锁年度热梗台词 ✨');
  const [bonkSeq, setBonkSeq] = useState(0);
  const sloganCountersRef = useRef<Record<string, number>>({});

  const poolPersonas = useMemo(() => {
    const matched = PERSONAS.filter((p) => p.match(data));
    return matched.length ? matched : PERSONAS;
  }, [data]);
  const [pIdx, setPIdx] = useState(() => data.insights ? 0 : hashHandle(data.user.handle) % poolPersonas.length);
  const basePersona = poolPersonas[pIdx % poolPersonas.length] ?? PERSONAS[PERSONAS.length - 1];
  const persona = useMemo(()=>({
    ...basePersona,
    short: pIdx===0 && data.insights ? data.insights.title : basePersona.short.replace('2026',String(data.user.year)),
  }),[basePersona,pIdx,data]);

  const matchedMemes = useMemo(() => MEMES_2026.map(m=>({...m,label:m.label.replaceAll("2026",String(data.user.year))})).filter((m) => m.match(data)).slice(0, 5), [data]);
  const equivalences = useMemo(() => buildEquivalences(S.apiUsd), [S.apiUsd]);
  const tokenLabel = useMemo(() => formatCompactTokens(S.totalTokens), [S.totalTokens]);
  const rateLabel = data.preview ? 'AI 闭环' : '主力模型';

  /* Web Audio 8-bit chiptune synth */
  const ensureAudio = useCallback(() => {
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!actxRef.current || actxRef.current.state === 'closed') actxRef.current = new AC();
      if (actxRef.current.state === 'suspended') void actxRef.current.resume();
    } catch {
      // AudioContext unavailable
    }
  }, []);

  const beep = useCallback(
    (freq: number, dur: number, vol: number, type: OscillatorType = 'square', delay = 0) => {
      if (!soundOnRef.current) return;
      const actx = actxRef.current;
      if (!actx || actx.state === 'closed') return;
      if (actx.state === 'suspended') void actx.resume();
      const t = actx.currentTime + delay;
      const o = actx.createOscillator();
      const g = actx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
      o.connect(g);
      g.connect(actx.destination);
      o.start(t);
      o.stop(t + dur);
    },
    [],
  );

  const coinSfx = useCallback(() => {
    if (!soundOnRef.current || !actxRef.current) return;
    beep(987.77, 0.07, 0.035, 'square', 0);
    beep(1318.5, 0.14, 0.035, 'square', 0.065);
  }, [beep]);

  const toggleSound = useCallback(() => {
    const next = !soundOnRef.current;
    soundOnRef.current = next;
    if (next) {
      ensureAudio();
    } else if (actxRef.current && actxRef.current.state === 'running') {
      void actxRef.current.suspend().catch(() => {});
    }
    setSoundOn(next);
  }, [ensureAudio]);

  useEffect(() => {
    if (!soundOn) return;
    const timer = window.setInterval(() => {
      if (!soundOnRef.current) return;
      const lullaby = idxRef.current === 6;
      const f = MELODY[stepIdxRef.current++ % MELODY.length] * (lullaby ? 0.5 : 1);
      beep(f, 0.16, lullaby ? 0.02 : 0.028, lullaby ? 'triangle' : 'square');
    }, 280);
    return () => {
      clearInterval(timer);
    };
  }, [soundOn, beep]);

  useEffect(() => {
    return () => {
      soundOnRef.current = false;
      if (actxRef.current) {
        void actxRef.current.close().catch(() => {});
        actxRef.current = null;
      }
    };
  }, []);

  /* Retro Pixel FX helpers */
  const pxBurst = useCallback((x: number, y: number, count = 14, spread = 72) => {
    const layer = fxRef.current;
    if (!layer) return;
    for (let i = 0; i < count; i++) {
      const s = document.createElement('i');
      s.className = 'px-spark';
      const ang = ((Math.PI * 2) / count) * i + (Math.random() - 0.5) * 0.35;
      const dist = spread * (0.5 + Math.random() * 0.7);
      const sz = 6 + Math.round(Math.random() * 4);
      s.style.cssText = `left:${x}px;top:${y}px;width:${sz}px;height:${sz}px;background:${PX_COLS[i % PX_COLS.length]};--tx:${(Math.cos(ang) * dist).toFixed(1)}px;--ty:${(Math.sin(ang) * dist - 10).toFixed(1)}px`;
      layer.appendChild(s);
      window.setTimeout(() => s.remove(), 760);
    }
  }, []);

  const pxPop = useCallback((x: number, y: number, text: string) => {
    const layer = fxRef.current;
    if (!layer) return;
    const b = document.createElement('div');
    b.className = 'px-pop';
    b.textContent = text;
    b.style.left = `${x}px`;
    b.style.top = `${y - 22}px`;
    layer.appendChild(b);
    window.setTimeout(() => b.remove(), 1150);
  }, []);

  const pxCoinShower = useCallback(() => {
    const layer = fxRef.current;
    if (!layer) return;
    const icons = ['🪙', '⭐', '💎', '⚡'];
    for (let i = 0; i < 10; i++) {
      window.setTimeout(() => {
        if (!fxRef.current) return;
        const c = document.createElement('span');
        c.className = 'px-coin-drop';
        c.textContent = icons[i % icons.length];
        c.style.left = `${18 + Math.random() * 64}%`;
        c.style.top = `${18 + Math.random() * 14}%`;
        fxRef.current.appendChild(c);
        window.setTimeout(() => c.remove(), 1200);
      }, i * 75);
    }
  }, []);

  const spawnMeteor = useCallback(() => {
    const card = nightCardRef.current;
    if (!card) return;
    const m = document.createElement('span');
    m.className = 'px-meteor';
    m.style.cssText = `left:${14 + Math.random() * 38}%;top:${8 + Math.random() * 24}%`;
    card.appendChild(m);
    window.setTimeout(() => m.remove(), 700);
  }, []);

  const bonkQuestionBlock = useCallback(
    (sceneIdx?: number) => {
      const current = sceneIdx ?? idxRef.current;
      const poolName = SCENE_POOLS[current] ?? 'timeline';
      const pool = getSlogans(poolName, data);
      const nextCount = ((sloganCountersRef.current[poolName] ?? -1) + 1) % pool.length;
      sloganCountersRef.current[poolName] = nextCount;
      setBonkText(pool[nextCount]);
      setBonkSeq((s) => s + 1);
      const pet = runnerPetRef.current;
      if (pet) {
        pet.classList.remove('jump');
        void pet.getBoundingClientRect();
        pet.classList.add('jump');
      }
      coinSfx();
    },
    [coinSfx, data],
  );

  const go = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(8, next));
      setIdx(clamped);
      onSceneChange?.(clamped);
      if (clamped === 3) pxCoinShower();
      if (clamped === 6) window.setTimeout(spawnMeteor, 400);
      bonkQuestionBlock(clamped);
    },
    [bonkQuestionBlock, onSceneChange, pxCoinShower, spawnMeteor],
  );

  // Initial slogan bonk on mount
  useEffect(() => {
    bonkQuestionBlock(initialScene);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (posterPreviewRef.current) return;
      if (e.key === ' ' && e.target instanceof HTMLButtonElement) return;
      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        go(idxRef.current + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        go(idxRef.current - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [go]);

  // Auto-cycle Scene 02 months
  useEffect(() => {
    if (idx !== 1) {
      setMonthPinned(false);
      return;
    }
    if (monthPinned || recordedMonths.length < 2) return;
    const timer = window.setInterval(() => {
      setActiveMonth((m) => recordedMonths[(recordedMonths.indexOf(m) + 1) % recordedMonths.length]);
    }, 3200);
    return () => clearInterval(timer);
  }, [idx, monthPinned, recordedMonths]);

  // Auto-cycle Scene 04 inventory slots
  useEffect(() => {
    if (idx !== 3) return;
    const timer = window.setInterval(() => {
      setEqCursor((c) => (c + 1) % equivalences.length);
    }, 2400);
    return () => clearInterval(timer);
  }, [idx, equivalences.length]);

  const handlePetClick = useCallback(
    (e: React.MouseEvent<HTMLSpanElement>, say: string) => {
      e.stopPropagation();
      const el = e.currentTarget;
      el.classList.remove('poked');
      void el.offsetWidth;
      el.classList.add('poked');
      const [x, y] = getStagePoint(stageRef.current, el);
      const now = Date.now();
      const tap = petTapRef.current;
      tap.count = now - tap.lastAt < 3000 ? tap.count + 1 : 1;
      tap.lastAt = now;
      pxBurst(x, y, tap.count >= 5 ? 20 : 12, tap.count >= 5 ? 84 : 58);
      coinSfx();
      if (onToggleTheme && tap.count === 3) {
        pxPop(x, y - 12, '再戳 2 下，像素要变软啦… ✨');
      } else if (onToggleTheme && tap.count === 4) {
        pxPop(x, y - 12, '还差 1 下！快变形了 ✨');
      } else if (onToggleTheme && tap.count >= 5) {
        tap.count = 0;
        onToggleTheme(true);
      } else {
        pxPop(x, y - 12, say);
      }
    },
    [coinSfx, onToggleTheme, pxBurst, pxPop],
  );

  const handleLogoTap = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!onToggleTheme) return;
      const now = Date.now();
      const tap = logoTapRef.current;
      tap.count = now - tap.lastAt < 3000 ? tap.count + 1 : 1;
      tap.lastAt = now;
      const [x, y] = getStagePoint(stageRef.current, e.currentTarget);
      if (tap.count === 3) {
        pxBurst(x, y + 8, 8, 40);
        pxPop(x + 28, y + 36, '再点 2 次解锁隐藏皮肤 ✨');
      } else if (tap.count === 4) {
        pxBurst(x, y + 8, 12, 48);
        pxPop(x + 28, y + 36, '还差 1 次！✨');
      } else if (tap.count >= 5) {
        tap.count = 0;
        pxBurst(x, y + 8, 18, 72);
        onToggleTheme(true);
      }
    },
    [onToggleTheme, pxBurst, pxPop],
  );

  /* Declarative 3D Pixel Skyline geometry */
  const heatmap = useMemo(() => {
    const scale = createHeatScale(data.daily);
    const COLS = data.daily ? 53 : 36;
    const ROWS = 7;
    const CX = data.daily ? 12.5 : 18.6;
    const RX = -4.0;
    const RY = 8.2;
    const OX = 68;
    const OY = 124;
    const proj = (c: number, r: number): [number, number] => [OX + c * CX + r * RX, OY + r * RY];
    const f = (n: number) => n.toFixed(1);

    const pBL = proj(-0.6, -0.5);
    const pBR = proj(COLS - 0.4, -0.5);
    const pFR = proj(COLS - 0.4, ROWS - 0.35);
    const pFL = proj(-0.6, ROWS - 0.35);
    const sh = 13;

    const slabFront = `${f(pFL[0])},${f(pFL[1])} ${f(pFR[0])},${f(pFR[1])} ${f(pFR[0])},${f(pFR[1] + sh)} ${f(pFL[0])},${f(pFL[1] + sh)}`;
    const slabRight = `${f(pFR[0])},${f(pFR[1])} ${f(pBR[0])},${f(pBR[1])} ${f(pBR[0])},${f(pBR[1] + sh)} ${f(pFR[0])},${f(pFR[1] + sh)}`;
    const slabTop = `${f(pBL[0])},${f(pBL[1])} ${f(pBR[0])},${f(pBR[1])} ${f(pFR[0])},${f(pFR[1])} ${f(pFL[0])},${f(pFL[1])}`;

    const months = Array.from({ length: 12 }, (_, m) => {
      const [mx, my] = proj(((m + 0.5) * COLS) / 12, ROWS - 0.35);
      return { label: `${m + 1}月`, x: f(mx), y: f(my + sh + 16) };
    });

    const ux = CX * 0.4;
    const vx = RX * 0.4;
    const vy = RY * 0.4;
    let peakTopPos: [number, number] | null = null;

    const bars: {
      key: string;
      delay: string;
      front: string;
      right: string;
      top: string;
      colors: [string, string, string];
      readText: string;
      estM: number;
      noteFreq: number;
    }[] = [];

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const offset = c * ROWS + r;
        if (data.daily && offset >= (Date.UTC(data.user.year+1,0,1)-Date.UTC(data.user.year,0,1))/86400000) continue;
        const date = new Date(Date.UTC(data.user.year, 0, 1 + offset)).toISOString().slice(0, 10);
        const mIdx = data.daily ? Number(date.slice(5, 7)) - 1 : Math.floor(c / 3);
        const mVal = data.monthlyTokensM[mIdx] || 0;
        const seed = ((c * 37 + r * 19 + 11) % 100) / 100;
        const isPeak = data.daily ? date === S.peakDate : c === COLS - 2 && r === 2;
        const heat = data.daily ? scale(data.daily[date] ?? 0) : null;
        const level = heat?.level ?? (mVal ? Math.min(3, Math.ceil((mVal / 3927 + seed / 3) * 3)) : 0);
        const lv = isPeak ? 4 : level;
        const h = heat?.height ?? (isPeak ? 82 : lv === 0 ? 3.5 : 12 + lv * 15 + Math.round(seed * 9));
        const [px, py] = proj(c, r);
        const BL = [px - ux - vx, py - vy];
        const BR = [px + ux - vx, py - vy];
        const FR = [px + ux + vx, py + vy];
        const FL = [px - ux + vx, py + vy];

        const estM = data.daily
          ? (data.daily[date] || 0) / 1e6
          : isPeak
            ? S.peakYi * 100
            : lv === 0
              ? 0
              : Math.round((mVal / 24) * (0.55 + seed * 0.9));
        const dayNum = data.daily ? Number(date.slice(8)) : Math.min(28, (c % 3) * 9 + r + 1);
        const readText = isPeak
          ? `[${S.peakLabel}] 峰值 ${peakTok.formatted} TOKEN · MAX!`
          : `[${String(mIdx + 1).padStart(2, '0')}/${String(dayNum).padStart(2, '0')}] ${
              data.daily ? (data.daily[date] ?? 0).toLocaleString('en-US') : estM >= 100 ? `${(estM / 100).toFixed(1)} 亿` : estM > 0 ? `${Math.round(estM)} M` : '休整日 0'
            } TOKEN`;

        bars.push({
          key: `${r}-${c}`,
          delay: `${c * 13 + r * 16}ms`,
          front: `${f(FL[0])},${f(FL[1] - h)} ${f(FR[0])},${f(FR[1] - h)} ${f(FR[0])},${f(FR[1])} ${f(FL[0])},${f(FL[1])}`,
          right: `${f(FR[0])},${f(FR[1] - h)} ${f(BR[0])},${f(BR[1] - h)} ${f(BR[0])},${f(BR[1])} ${f(FR[0])},${f(FR[1])}`,
          top: `${f(BL[0])},${f(BL[1] - h)} ${f(BR[0])},${f(BR[1] - h)} ${f(FR[0])},${f(FR[1] - h)} ${f(FL[0])},${f(FL[1] - h)}`,
          colors: HEAT_PAL[lv],
          readText,
          estM,
          noteFreq: PENTA[(c + r) % PENTA.length],
        });
        if (isPeak) peakTopPos = [px, py - h];
      }
    }

    return { slabFront, slabRight, slabTop, months, bars, peakTopPos };
  }, [data.daily, data.monthlyTokensM, data.peakTokens, S.peakDate, S.peakLabel, S.peakYi]);

  const currentMonth = data.monthlyModels[activeMonth] ?? data.monthlyModels[0];
  const runnerPct = Math.min(82, 6 + idx * 9.2);
  const litCount = litWins.filter(Boolean).length;

  return (
    <div className="annual-pixel" ref={stageRef}>
      <AnnualSprites theme="pixel" />
      <div className="fx-layer" ref={fxRef} />

      <header className="topbar">
        <div className="hud-brand" onClick={handleLogoTap}>
          <svg>
            <use href="#ico-juejin" />
          </svg>
          <span>稀土掘金</span>
        </div>
        <div className="top-actions">
          <span className="hud-pill">
            <span className="hud-dot" aria-hidden="true" />
            <span className="hud-label">年度用量</span>
            <b className="hud-val">{tokenLabel}</b>
            <span className="hud-unit">Token</span>
          </span>
          <a
            className="action activity-link"
            href={ANNUAL_ACTIVITY_SHARE_URL}
            target="_blank"
            rel="noopener noreferrer"
            title="分享领好礼"
            aria-label="分享领好礼"
            onClick={() => coinSfx()}
          >
            <PxGiftIcon size={16} />
            <span>分享领好礼</span>
          </a>
          {themeUnlocked && onToggleTheme && (
            <button
              className="action"
              type="button"
              aria-label="切换 3D 软陶版"
              title="切换 3D 软陶版"
              onClick={() => onToggleTheme(false)}
            >
              <ClayModeIcon />
            </button>
          )}
          <button
            className="action"
            type="button"
            aria-pressed={soundOn}
            aria-label={soundOn ? '关闭声音' : '开启声音'}
            title={soundOn ? '关闭声音' : '开启声音'}
            onClick={toggleSound}
          >
            <VolumeMuteIcon />
            <VolumePlayingIcon />
          </button>
          <Link className="action home-link" to="/dashboard" title="我的用量" aria-label="返回我的用量">
            <UsageChartIcon />
          </Link>
        </div>
      </header>

      <main className="deck">
        {/* 01 Cover */}
        <section className={`scene${idx === 0 ? ' on' : ''}`}>
          <div className="inner">
            <div className="pet-row">
              <span className="px-pet" onClick={(e) => handlePetClick(e, '+1 UP 💙')}>
                <svg width="68" height="68">
                  <use href="#pet-yoyo" />
                </svg>
              </span>
              <span
                className="px-pet"
                style={{ animationDelay: '.3s' }}
                onClick={(e) => handlePetClick(e, '风扇起飞 🛫')}
              >
                <svg width="82" height="82">
                  <use href="#pet-hawking" />
                </svg>
              </span>
              <span
                className="px-pet"
                style={{ animationDelay: '.6s' }}
                onClick={(e) => handlePetClick(e, '暴击连击 ⚡')}
              >
                <svg width="68" height="68">
                  <use href="#pet-click" />
                </svg>
              </span>
            </div>
            <div className="px-num">{data.user.year}</div>
            <h1 className="title">AI 编程年度报告</h1>
            <p className="sub">
              @{data.user.handle} · {S.activeDays} 天活跃 · {S.sessions.toLocaleString()} 次会话
            </p>
            <button
              className="px-btn gold"
              type="button"
              onClick={() => {
                go(1);
              }}
            >
              PRESS START ▶
            </button>
            <div className="cover-shortcuts">
              <button
                className="cover-shortcut result-shortcut"
                type="button"
                onClick={() => go(8)}
              >
                <PxTrophyIcon size={14} />
                <span>直接看海报</span>
              </button>
              <button
                className="sound-shortcut"
                type="button"
                aria-pressed={soundOn}
                onClick={toggleSound}
              >
                {soundOn ? <VolumePlayingIcon /> : <VolumeMuteIcon />}
                <span>{soundOn ? '8-bit 音效已开启' : '开启 8-bit 音效'}</span>
              </button>
            </div>
          </div>
        </section>

        {/* 02 12-Month Model Cartridges */}
        <section className={`scene${idx === 1 ? ' on' : ''}`}>
          <div className="inner" style={{ gap: 11, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 14, flexWrap: 'wrap', justifyContent: 'center' }}>
              <h2 className="title">{data.user.year} 追新模型图鉴</h2>
              <span className="px-num coral" style={{ fontSize: 48 }}>
                <CountUpValue target={S.modelsTried} active={idx === 1} />
                <small>款</small>
              </span>
            </div>
            {recordedMonths.length > 0 && recordedMonths.length < 12 && (
              <div className="year-strip">
                <div className="strip-dots" role="tablist" aria-label="全年活跃月份">
                  {data.monthlyModels.map((m, i) => {
                    const has = recordedMonths.includes(i);
                    const on = has && activeMonth === i;
                    return (
                      <button
                        type="button"
                        key={m.month}
                        className={`strip-dot${has ? ' has' : ''}${on ? ' on' : ''}`}
                        disabled={!has}
                        aria-pressed={on}
                        title={has ? `${m.month}月` : `${m.month}月 暂无记录`}
                        onClick={() => {
                          selectMonth(i);
                          beep(523 + i * 45, 0.06, 0.02, 'square');
                        }}
                      >
                        {m.month}
                      </button>
                    );
                  })}
                </div>
                <span className="strip-meta">
                  <b>{recordedMonths[0] + 1}月</b>启程 · 活跃 <b>{recordedMonths.length}/12</b> 个月
                </span>
              </div>
            )}
            {recordedMonths.length > 0 && (
              <div className={`cart-grid cols-${cartridgeCols(recordedMonths.length)}`}>
                {recordedMonths.map((i) => {
                  const m = data.monthlyModels[i];
                  const label = m.models[0] === '—' ? '模型未知' : m.models[0];
                  return (
                    <button
                      type="button"
                      key={m.month}
                      className={`cart${activeMonth === i ? ' on' : ''}`}
                      aria-pressed={activeMonth === i}
                      title={label}
                      onMouseEnter={() => selectMonth(i)}
                      onFocus={() => selectMonth(i)}
                      onClick={(e) => {
                        selectMonth(i);
                        const [x, y] = getStagePoint(stageRef.current, e.currentTarget);
                        pxBurst(x, y, 8, 42);
                        beep(523 + i * 45, 0.07, 0.025, 'square');
                      }}
                    >
                      <span className="cm">{String(m.month).padStart(2, '0')}月</span>
                      <span className="cn">{label}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {currentMonth && recordedMonths.length > 0 && (() => {
              const primaryTags = currentMonth.models.filter((name) => name !== '—');
              const primarySet = new Set(primaryTags.map((name) => name.toLowerCase()));
              const extraTags = recordedMonths.length <= 2
                ? data.topModels
                    .map((t) => t.name)
                    .filter((name) => name && name !== '—' && !primarySet.has(name.toLowerCase()))
                    .slice(0, 3)
                : [];
              return (
                <div className="px-card blue cart-readout">
                  <div>
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--blue)' }}>
                      {data.user.year} · {String(currentMonth.month).padStart(2, '0')}月
                    </div>
                    <div style={{ fontSize: 14, marginTop: 3 }}>{currentMonth.note}</div>
                  </div>
                  <div className="cart-tags">
                    {primaryTags.map((modelName) => (
                      <span className="cart-tag" key={modelName}>
                        {modelName}
                      </span>
                    ))}
                    {extraTags.map((modelName) => (
                      <span className="cart-tag muted" key={`top-${modelName}`}>
                        {modelName}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>
        </section>

        {/* 03 Agents */}
        <section className={`scene${idx === 2 ? ' on' : ''}`}>
          <div className="inner">
            <h2 className="title">年度主力 Agent 战队</h2>
            <div className="px-card hp-box">
              <div className="hp-bar">
                {data.agents.map((a, i) => (
                  <div
                    key={a.id + i}
                    className={`hp-seg${pulsedAgent === i ? ' pulse' : ''}`}
                    style={
                      {
                        '--w': `${a.share}%`,
                        background: BAR_COLORS[i % BAR_COLORS.length],
                      } as CSSProperties
                    }
                  >
                    {a.share >= 12 ? `${a.name} ${a.share}%` : ''}
                  </div>
                ))}
              </div>
              <div className="agent-chips">
                {data.agents.map((a, i) => (
                  <span
                    key={a.id + i}
                    className="a-chip"
                    onClick={(e) => {
                      setPulsedAgent(i);
                      window.setTimeout(() => setPulsedAgent((cur) => (cur === i ? null : cur)), 360);
                      const [x, y] = getStagePoint(stageRef.current, e.currentTarget);
                      pxBurst(x, y, 10, 48);
                      if (actxRef.current) beep(620 + i * 100, 0.09, 0.028, 'square');
                    }}
                  >
                    <AnnualAgentIcon agent={a} size={18} />
                    {a.name} <b>{a.share}%</b>
                  </span>
                ))}
              </div>
            </div>
            <span className="px-pet" onClick={(e) => handlePetClick(e, '全队满血出击 🐙')}>
              <svg width="68" height="68">
                <use href="#pet-hawking" />
              </svg>
            </span>
          </div>
        </section>

        {/* 04 Tokens & Item Inventory */}
        <section className={`scene${idx === 3 ? ' on' : ''}`}>
          <div className="inner">
            <p className="title">
              年度消耗{' '}
              <b style={{ color: 'var(--blue)' }}>
                <CountUpValue target={totalTok.value} decimals={totalTok.decimals} active={idx === 3} />
              </b>{' '}
              {totalTok.unit ? `${totalTok.unit} ` : ''}Token
            </p>
            <div className="px-num gold">
              <CountUpValue target={S.apiUsd} active={idx === 3} usd />
            </div>
            <div className="inv-grid">
              {equivalences.map((eq, i) => (
                <div
                  key={eq.title}
                  className={`inv-slot${eqCursor === i ? ' on' : ''}`}
                  onMouseEnter={() => setEqCursor(i)}
                  onClick={(e) => {
                    const [x, y] = getStagePoint(stageRef.current, e.currentTarget);
                    pxBurst(x, y, 12, 52);
                    pxPop(x, y - 12, eq.sub);
                    coinSfx();
                  }}
                >
                  <span className="ic">{eq.ico}</span>
                  <b>{eq.val}</b>
                  <span>{eq.title}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 05 3D Pixel Skyline */}
        <section className={`scene${idx === 4 ? ' on' : ''}`}>
          <div className="inner" style={{ gap: 9 }}>
            <h2 className="title">
              <span style={{ color: 'var(--blue)', fontFamily: 'var(--font-din)', fontSize: '1.35em' }}>
                <CountUpValue target={S.burnDays} active={idx === 4} />
              </span>{' '}
              天在烧 Token
            </h2>
            <div className="px-card heat-box">
              <div className="heat-top">
                <span>{data.user.year} PIXEL SKYLINE</span>
                <span className="heat-legend">
                  LOW
                  <i style={{ background: '#E6EEFB' }} />
                  <i style={{ background: '#9CC4FF' }} />
                  <i style={{ background: '#4D97FF' }} />
                  <i style={{ background: '#1F6FE5' }} />
                  HIGH · <i style={{ background: '#F4B820' }} /> PEAK
                </span>
              </div>
              <svg className="heat3d" viewBox="0 0 780 232">
                <polygon points={heatmap.slabFront} fill="#C8D7EE" />
                <polygon points={heatmap.slabRight} fill="#B3C6E4" />
                <polygon points={heatmap.slabTop} fill="#EEF4FD" />
                {heatmap.months.map((m) => (
                  <text
                    key={m.label}
                    x={m.x}
                    y={m.y}
                    textAnchor="middle"
                    fill="#324064"
                    fontSize="13"
                    fontFamily="var(--font-mono)"
                  >
                    {m.label}
                  </text>
                ))}
                {heatmap.bars.map((bar) => (
                  <g
                    key={bar.key}
                    className="px-bar"
                    style={{ '--d': bar.delay } as CSSProperties}
                    onMouseEnter={() => {
                      setHeatRead(bar.readText);
                      if (actxRef.current && bar.estM > 0) beep(bar.noteFreq, 0.08, 0.022, 'triangle');
                    }}
                    onClick={(e) => {
                      const [sx, sy] = getStagePoint(stageRef.current, e.currentTarget);
                      pxBurst(sx, sy, 8, 40);
                      if (actxRef.current) beep(bar.noteFreq, 0.1, 0.03, 'square');
                    }}
                  >
                    <polygon points={bar.front} fill={bar.colors[1]} />
                    <polygon points={bar.right} fill={bar.colors[2]} />
                    <polygon points={bar.top} fill={bar.colors[0]} />
                  </g>
                ))}
                {heatmap.peakTopPos && (
                  <g className="peak-flag">
                    <rect
                      x={(heatmap.peakTopPos[0] - 1).toFixed(1)}
                      y={(heatmap.peakTopPos[1] - 18).toFixed(1)}
                      width="2"
                      height="15"
                      fill="#C28908"
                    />
                    <rect
                      x={(heatmap.peakTopPos[0] - 58).toFixed(1)}
                      y={(heatmap.peakTopPos[1] - 42).toFixed(1)}
                      width="116"
                      height="24"
                      rx="4"
                      fill="#F4B820"
                    />
                    <text
                      x={heatmap.peakTopPos[0].toFixed(1)}
                      y={(heatmap.peakTopPos[1] - 26).toFixed(1)}
                      textAnchor="middle"
                      fill="#5A3B00"
                      fontSize="12"
                      fontFamily="var(--font-mono)"
                    >
                      ★ {S.peakLabel} · {peakTok.formatted}
                    </text>
                  </g>
                )}
              </svg>
              <div className="heat-hud">
                <span>{heatRead}</span>
                <span>STREAK {S.streakDays}D 🔥</span>
              </div>
            </div>
          </div>
        </section>

        {/* 06 Model share */}
        <section className={`scene${idx === 5 ? ' on' : ''}`}>
          <div className="inner">
            <p className="title">{data.preview ? 'AI 自动闭环占比' : '主力模型 Token 占比'}</p>
            <div className="px-num">
              <CountUpValue target={S.shareRate} active={idx === 5} />
              <small>%</small>
            </div>
            <ModelShareBar
              data={data}
              theme="pixel"
              onActivate={(bar) => {
                const [x, y] = getStagePoint(stageRef.current, bar);
                pxBurst(x, y, 16, 76);
                pxPop(x, y - 14, 'STAGE CLEAR · 单测全绿 ✅');
                coinSfx();
              }}
            />
            <span className="px-pet" onClick={(e) => handlePetClick(e, 'STAGE CLEAR ✅')}>
              <svg width="66" height="66">
                <use href="#pet-yoyo" />
              </svg>
            </span>
          </div>
        </section>

        {/* 07 Midnight Pixel Window */}
        <section className={`scene${idx === 6 ? ' on' : ''}`}>
          <div className="inner">
            <div
              className="night-px"
              ref={nightCardRef}
              onClick={() => {
                spawnMeteor();
                if (actxRef.current) beep(1046.5, 0.12, 0.025, 'triangle');
              }}
            >
              {STARS.map(([l, t], i) => (
                <span
                  key={`${l}-${t}`}
                  className="px-star"
                  style={{ left: `${l}%`, top: `${t}%`, animationDelay: `${i * 0.3}s` }}
                />
              ))}
              <div>
                <div className="px-bldg">
                  {litWins.map((isLit, i) => (
                    <div
                      key={i}
                      className={`px-win${isLit ? ' lit' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setLitWins((prev) => {
                          const next = [...prev];
                          next[i] = !next[i];
                          if (actxRef.current) beep(next[i] ? 660 : 330, 0.06, 0.025, 'square');
                          return next;
                        });
                      }}
                    />
                  ))}
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: '#A5B8E0', marginTop: 8, textAlign: 'center' }}>
                  点窗户开关灯 · 点夜空放流星 · <b style={{ color: '#FFD64D' }}>{litCount}</b> LIT
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, position: 'relative', zIndex: 2 }}>
                <span style={{ fontFamily: 'var(--font-mono)', color: '#FFD64D', fontSize: 12 }}>
                  {S.lateDate} · 最晚活跃时段
                </span>
                <div style={{ fontFamily: 'var(--font-din)', fontSize: 72, lineHeight: 0.92 }}>{S.lateTime}</div>
                <span
                  className="px-pet"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={(e) => handlePetClick(e, 'Zzz 改完就睡 🌙')}
                >
                  <svg width="54" height="54">
                    <use href="#pet-yoyo" />
                  </svg>
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* 08 RPG Character Sheet */}
        <section className={`scene${idx === 7 ? ' on' : ''}`}>
          <div className="inner">
            <div className="px-card rpg-card">
              <div className="rpg-avatar" ref={rpgAvatarRef}>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--blue-dark)' }}>
                  {persona.rarity}
                </span>
                <span className="px-pet" onClick={(e) => handlePetClick(e, 'LEVEL UP ✨')}>
                  <svg width="96" height="96">
                    <use href={persona.pet} />
                  </svg>
                </span>
                <button
                  className="px-btn soft mini"
                  type="button"
                  onClick={() => {
                    const nextIdx = (pIdx + 1) % poolPersonas.length;
                    setPIdx(nextIdx);
                    const nextP = poolPersonas[nextIdx];
                    const [x, y] = getStagePoint(stageRef.current, rpgAvatarRef.current);
                    pxBurst(x, y, 24, 110);
                    pxPop(x, y - 22, `LEVEL UP · ${nextP.rarity}`);
                    bonkQuestionBlock();
                  }}
                >
                  🎲 切换称号
                </button>
              </div>
              <div>
                <h2 style={{ margin: 0, fontSize: 'clamp(24px,3.2vw,36px)', lineHeight: 1.15 }}>
                  {pIdx===0 && data.insights ? persona.short : persona.line1.replace('2026',String(data.user.year))+' · '+persona.line2}
                </h2>
                <div style={{ marginTop: 8 }}>
                  {persona.stats.map(([k, v]) => (
                    <div className="stat-row" key={k}>
                      <span>{k}</span>
                      <div className="stat-bar">
                        <i style={{ '--w': `${v}%` } as CSSProperties} />
                      </div>
                      <span style={{ fontFamily: 'var(--font-din)', color: 'var(--blue)' }}>{v}</span>
                    </div>
                  ))}
                </div>
                <div className="meme-strip">
                  {matchedMemes.map((m, i) => (
                    <span
                      key={m.id}
                      className={`meme-chip${activeMeme === i ? ' on' : ''}`}
                      onMouseEnter={() => setActiveMeme(i)}
                    >
                      {m.label}
                    </span>
                  ))}
                </div>
                <div style={{ fontSize: 12, color: 'var(--ink-2)', marginTop: 8 }}>
                  {matchedMemes[activeMeme]?.note ?? ''}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 09 Bento Save Cartridge Poster */}
        <section className={`scene${idx === 8 ? ' on' : ''}`}>
          <div className="inner">
            <div className="px-card gold save-card">
              <AnnualSprites theme="pixel" prefix="poster-" />
              <div className="save-head">
                <div className="save-user">
                  <span className="px-pet save-pet" onClick={(e) => handlePetClick(e, '存档成功 💾')}>
                    <svg width="42" height="42">
                      <use href={`#poster-${persona.pet.slice(1)}`} />
                    </svg>
                  </span>
                  <div className="save-user-meta">
                    <div className="save-handle">@{data.user.handle}</div>
                    <div className="save-persona">
                      <PxTrophyIcon size={12} />
                      <span>{persona.short}</span>
                    </div>
                  </div>
                </div>
                <span className="save-tag">SAVE #{data.user.year}</span>
              </div>

              {data.insights && (
                <div style={{fontSize:14,lineHeight:1.5,overflowWrap:'anywhere'}}>
                  <strong>{data.insights.keywords.join(' · ')}</strong>
                </div>
              )}
              {/* Bento Row 1: Hero Token + Mini Heatmap | Active Days + Streak */}
              <div className="bento-row-1">
                <div className="bento-tile hero-tile">
                  <div className="tile-kicker">
                    <PxBoltIcon size={13} />
                    <span>年度消耗 Token</span>
                  </div>
                  <div className="hero-val">{totalTok.formatted}</div>
                  <div className="mini-hm" aria-hidden="true">
                    {miniHeatmap.map((col, ci) => (
                      <div className="mini-hm-col" key={ci}>
                        {col.map((lv, ri) => (
                          <i key={ri} className={`lv-${lv}`} />
                        ))}
                      </div>
                    ))}
                  </div>
                  <div className="mini-hm-months">
                    <span>1月</span>
                    <span>4月</span>
                    <span>7月</span>
                    <span>10月</span>
                  </div>
                </div>

                <div className="bento-stack">
                  <div className="bento-tile">
                    <div className="tile-kicker">
                      <PxCalendarIcon size={13} />
                      <span>活跃打卡</span>
                    </div>
                    <b className="tile-val">{S.activeDays} 天</b>
                    <span className="tile-sub">追新 {S.modelsTried} 款模型</span>
                  </div>
                  <div className="bento-tile warm">
                    <div className="tile-kicker">
                      <PxFlameIcon size={13} />
                      <span>最长连烧</span>
                    </div>
                    <b className="tile-val warm">{S.streakDays} 天</b>
                    <span className="tile-sub">连续不断电</span>
                  </div>
                </div>
              </div>

              {/* Bento Row 2: Valuation + Sessions | Top Agent Showcase */}
              <div className="bento-row-2">
                <div className="bento-stack">
                  <div className="bento-tile">
                    <div className="tile-kicker">
                      <PxCoinIcon size={13} />
                      <span>算力估值</span>
                    </div>
                    <b className="tile-val dark">{formatUsd(S.apiUsd)}</b>
                    <span className="tile-sub">
                      {rateLabel} {S.shareRate}%
                    </span>
                  </div>
                  <div className="bento-tile">
                    <div className="tile-kicker">
                      <PxChatIcon size={13} />
                      <span>AI 会话</span>
                    </div>
                    <b className="tile-val">{S.sessions.toLocaleString()} 次</b>
                    <span className="tile-sub">全年高频协作</span>
                  </div>
                </div>

                <div className="bento-tile agent-tile">
                  <div className="tile-kicker">
                    <PxCpuIcon size={13} />
                    <span>本命搭子 · 主力 Agent</span>
                  </div>
                  <div className="top-agent-row">
                    {data.agents[0] && (
                      <AnnualAgentIcon agent={data.agents[0]} size={24} className="top-agent-ico" poster />
                    )}
                    <b className="top-agent-name">{data.agents[0]?.name ?? 'AI Agent'}</b>
                    <span className="top-agent-pct">{data.agents[0]?.share ?? 100}%</span>
                  </div>
                  {data.leadingModel && (
                    <p className="summary-leading-model">主力模型 · {data.leadingModel}</p>
                  )}
                  <div className="mini-agent-bar">
                    {data.agents.map((a, i) => (
                      <i
                        key={a.id + i}
                        style={{ width: `${Math.max(4, a.share)}%`, background: BAR_COLORS[i % BAR_COLORS.length] }}
                      />
                    ))}
                  </div>
                  <div className="mini-agent-legend">
                    {data.agents.slice(0, 4).map((a, i) => (
                      <span key={a.id + i} className="mini-agent-item">
                        <i style={{ background: BAR_COLORS[i % BAR_COLORS.length] }} />
                        <span>
                          {a.name} <b>{a.share}%</b>
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* Bento Row 3: Midnight & Peak Highlight Strip */}
              <div className="bento-night-strip">
                <div className="night-strip-item">
                  <PxMoonIcon size={14} />
                  <span className="ns-label">{S.lateDate} 最晚收工</span>
                  <b className="ns-val">{S.lateTime}</b>
                </div>
                <div className="night-strip-item right">
                  <PxTrophyIcon size={14} />
                  <span className="ns-label">峰值 {S.peakLabel}</span>
                  <b className="ns-val gold">{peakTok.formatted}</b>
                </div>
              </div>

              {/* QR Share Dock */}
              <div className="qr-dock">
                <div className="qr-cta">
                  <b>{data.share.ctaTitle}</b>
                  <span>{data.share.ctaSub}</span>
                  <span className="qr-url" title={data.share.displayUrl}>{data.share.displayUrl}</span>
                </div>
                <div className="qr-box">
                  <QrCodeSvg url={data.share.url} fg="#243356" bg="#FFFFFF" accent="#2578FF" rounded={false} />
                  <svg className="qr-logo">
                    <use href="#poster-ico-juejin" />
                  </svg>
                </div>
              </div>
            </div>
            <div className="save-actions">
              <button
                ref={saveBtnRef}
                className="px-btn"
                type="button"
                onClick={async () => {
                  const [fx, fy] = getStagePoint(stageRef.current, saveBtnRef.current);
                  try {
                    const result = await saveAnnualPoster(
                      'pixel',
                      data,
                      persona,
                      rateLabel,
                      `vibe-coding-${data.user.year}-${data.user.handle}-pixel.png`,
                    );
                    if (result.mode === 'preview') {
                      setPosterPreviewUrl(result.dataUrl);
                      coinSfx();
                      return;
                    }
                  } catch {
                    pxPop(fx, fy - 14, '海报生成失败，请重试');
                    return;
                  }
                  pxBurst(fx, fy, 20, 86);
                  pxPop(fx, fy - 14, '像素海报已保存 🎉');
                  coinSfx();
                }}
              >
                <PxDownloadIcon size={15} />
                <span>保存海报</span>
              </button>
              {!isWeChat && (
                <button
                  ref={copyBtnRef}
                  className="px-btn soft"
                  type="button"
                  onClick={async () => {
                    const fallbackTxt = `Vibe Coding ${data.user.year} 年度报告｜@${data.user.handle}\n称号：${persona.short}\n年度算力：${totalTok.formatted} Token (${formatUsd(S.apiUsd)}) · ${rateLabel} ${S.shareRate}% · 连烧 ${S.streakDays} 天\n扫码生成你的：${data.share.url}`;
                    const mode = await copyAnnualPoster('pixel', data, persona, rateLabel, fallbackTxt);
                    const [fx, fy] = getStagePoint(stageRef.current, copyBtnRef.current);
                    if (mode === 'error') {
                      pxPop(fx, fy - 14, '复制失败，请重试');
                      return;
                    }
                    setCopyState(mode);
                    pxBurst(fx, fy, 14, 62);
                    pxPop(fx, fy - 14, mode === 'image' ? '年终总结卡片已复制 🖼️' : '文案已复制 📋');
                    coinSfx();
                    window.setTimeout(() => setCopyState('idle'), 2000);
                  }}
                >
                  <PxCopyIcon size={15} />
                  <span>
                    {copyState === 'image' ? '已复制' : copyState === 'text' ? '已复制文案' : '复制海报'}
                  </span>
                </button>
              )}
              <a
                className="px-btn gold"
                href={ANNUAL_ACTIVITY_SHARE_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => coinSfx()}
              >
                <PxGiftIcon size={17} />
                <span>分享领好礼</span>
              </a>
              <button className="px-btn soft" type="button" title="重看一遍" aria-label="重看一遍" onClick={() => go(0)}>
                <PxReplayIcon size={18} />
              </button>
            </div>
          </div>
        </section>
      </main>

      <PosterSavePreviewModal
        dataUrl={posterPreviewUrl}
        theme="pixel"
        onClose={() => setPosterPreviewUrl(null)}
      />

      <footer className="runner-dock">
        <button className="px-btn soft mini" type="button" disabled={idx === 0} onClick={() => go(idx - 1)}>
          ◀ 上一关
        </button>
        <div className="runner-track">
          <div key={`coin-${bonkSeq}`} className="coin-fx fly">
            +100 XP
          </div>
          <div
            key={`bonk-${bonkSeq}`}
            className="bonk-bubble pop"
            title="点一下顶问号方块换一句"
            onClick={() => {
              ensureAudio();
              bonkQuestionBlock();
            }}
          >
            <span className="q-block hit">?</span>
            <span className="bonk-text">{bonkText}</span>
          </div>
          <svg
            ref={runnerPetRef}
            className="runner-pet"
            style={{ left: `${runnerPct}%` }}
          >
            <use href={PET_IDS[idx % PET_IDS.length]} />
          </svg>
          <div className="px-floor" />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
          <span className="stage-step">STAGE {String(idx + 1).padStart(2, '0')}/09</span>
          <button className="px-btn mini" type="button" disabled={idx === 8} onClick={() => go(idx + 1)}>
            下一关 ▶
          </button>
        </div>
      </footer>
    </div>
  );
}
