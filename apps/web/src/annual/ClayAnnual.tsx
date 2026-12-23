import { createHeatScale } from './heat-scale';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link } from '@tanstack/react-router';
import {
  IconBolt,
  IconCalendarStats,
  IconCoin,
  IconCopy,
  IconCpu,
  IconDownload,
  IconFlame,
  IconGift,
  IconMessageDots,
  IconMoonStars,
  IconRefresh,
  IconTrophy,
} from '@tabler/icons-react';
import {
  buildEquivalences,
  formatUsd,
  getSlogans,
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
  ModelShareBar,
  PixelModeIcon,
  CountUpValue,
  getStagePoint,
  PosterSavePreviewModal,
  QrCodeSvg,
  UsageChartIcon,
  VolumeMuteIcon,
  VolumePlayingIcon,
} from './shared';
import './clay.css';

const FX_COLORS = ['#2B84FF', '#FF8C42', '#FFD44D', '#3BD49E', '#FF7EA5'];
const SEG_COLORS = [
  'linear-gradient(180deg,#404D6B,#232B3E)',
  'linear-gradient(180deg,#F29674,#D97757)',
  'linear-gradient(180deg,#529FFF,#2B84FF)',
  'linear-gradient(180deg,#C8D2E3,#A8B4CA)',
];
const LEAD = [76, 0, 79, 0, 84, 0, 79, 76, 74, 0, 77, 0, 81, 0, 79, 0, 72, 0, 76, 79, 81, 0, 79, 0, 74, 76, 79, 0, 76, 0, 0, 0];

function formatMonthRange(months: number[]): string {
  if (!months.length) return '';
  const sorted = [...new Set(months)].sort((a, b) => a - b);
  if (sorted.length === 1) return `${sorted[0]}月`;
  let contiguous = true;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) {
      contiguous = false;
      break;
    }
  }
  if (contiguous) return `${sorted[0]}–${sorted[sorted.length - 1]}月`;
  return sorted.length <= 3 ? sorted.map((m) => `${m}月`).join('·') : `${sorted.length}个月`;
}
const STARS: [number, number][] = [
  [14, 14],
  [32, 8],
  [62, 12],
  [84, 18],
  [91, 42],
  [76, 82],
  [48, 16],
];

const CLAY_PAL = {
  0: { h: 3.5, t: '#EAF1FB', f: '#DCE6F6', r: '#CEDBF0' },
  1: { h: 14, t: '#CBE2FF', f: '#9DC6FF', r: '#7BB0FF' },
  2: { h: 26, t: '#8EC1FF', f: '#589FFF', r: '#3484F7' },
  3: { h: 42, t: '#5CA2FF', f: '#2B84FF', r: '#1866DB' },
  4: { h: 58, t: '#3B8CFF', f: '#1C6BE0', r: '#1252B8' },
  peak: { h: 82, t: '#FFE88A', f: '#FFD245', r: '#E2AA12' },
} as const;

function AutoSlogan({
  pool,
  data,
  active,
  blue = false,
  onTone,
}: {
  pool: SloganPoolName;
  data: AnnualReportData;
  active: boolean;
  blue?: boolean;
  onTone: () => void;
}) {
  const lines = useMemo(() => getSlogans(pool, data), [pool, data]);
  const [index, setIndex] = useState(0);
  const [swapping, setSwapping] = useState(false);

  const step = useCallback(() => {
    setSwapping(true);
    window.setTimeout(() => {
      setIndex((i) => (i + 1) % lines.length);
      setSwapping(false);
    }, 220);
  }, [lines.length]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(step, 3600);
    return () => clearInterval(timer);
  }, [active, step]);

  return (
    <div
      className={`auto-slogan${blue ? ' blue' : ''}${swapping ? ' swapping' : ''}`}
      onClick={() => {
        step();
        onTone();
      }}
    >
      {lines[index % lines.length]}
    </div>
  );
}

export function ClayAnnual({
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
  const orb1Ref = useRef<HTMLDivElement>(null);
  const orb2Ref = useRef<HTMLDivElement>(null);
  const orb3Ref = useRef<HTMLDivElement>(null);
  const activeInnerRef = useRef<HTMLDivElement | null>(null);
  const nightCardRef = useRef<HTMLDivElement>(null);
  const gachaOrbRef = useRef<HTMLDivElement>(null);
  const saveBtnRef = useRef<HTMLButtonElement>(null);

  const [cur, setCur] = useState(initialScene);
  const curRef = useRef(initialScene);
  curRef.current = cur;

  const petTapRef = useRef({ count: 0, lastAt: 0 });
  const logoTapRef = useRef({ count: 0, lastAt: 0 });

  const [soundOn, setSoundOn] = useState(false);
  const soundOnRef = useRef(false);
  const actxRef = useRef<AudioContext | null>(null);
  const bstepRef = useRef(0);
  const wheelLockRef = useRef(0);

  const [mLit, setMLit] = useState(0);
  const [pulsedAgent, setPulsedAgent] = useState<number | null>(null);
  const [eqI, setEqI] = useState(0);
  const totalTok = useMemo(() => splitTokenDisplay(S.totalTokens), [S.totalTokens]);
  const peakTok = useMemo(() => splitTokenDisplay(S.peakTokens), [S.peakTokens]);
  const [heatRead, setHeatRead] = useState(`单日峰值 · ${S.peakLabel} · ${peakTok.formatted} Token`);
  const [litWins, setLitWins] = useState<boolean[]>(() => Array.from({ length: 16 }, (_, i) => i === 6));
  const [pIdx, setPIdx] = useState(0);
  const [holdVal, setHoldVal] = useState(0);
  const [holding, setHolding] = useState(false);
  const holdIntRef = useRef<number | null>(null);
  const holdValRef = useRef(0);
  const [copyState, setCopyState] = useState<'idle' | 'image' | 'text'>('idle');
  const isWeChat = useMemo(() => isWeChatBrowser(), []);
  const [posterPreviewUrl, setPosterPreviewUrl] = useState<string | null>(null);
  const posterPreviewRef = useRef<string | null>(null);
  posterPreviewRef.current = posterPreviewUrl;
  const copyBtnRef = useRef<HTMLButtonElement>(null);
  const miniHeatmap = useMemo(() => buildMiniHeatmapLevels(data), [data]);

  const matchedPersonas = useMemo(() => {
    const m = PERSONAS.filter((p) => p.match(data));
    return m.length ? m : PERSONAS;
  }, [data]);
  const matchedMemes = useMemo(() => {
    const m = MEMES_2026.map(m=>({...m,label:m.label.replaceAll("2026",String(data.user.year))})).filter((x) => x.match(data));
    return m.length ? m : MEMES_2026;
  }, [data]);
  const basePersona = matchedPersonas[pIdx % matchedPersonas.length];
  const persona = useMemo(()=>({
    ...basePersona,
    short: pIdx===0 && data.insights ? data.insights.title : basePersona.short.replace('2026',String(data.user.year)),
  }),[basePersona,pIdx,data]);
  const activeMeme = matchedMemes[pIdx % matchedMemes.length] ?? matchedMemes[0];

  const modelEntries = useMemo(() => {
    const grouped = new Map<string, { name: string; months: number[] }>();
    for (const m of data.monthlyModels) {
      for (const raw of m.models) {
        const name = raw.trim();
        if (!name || name === '—') continue;
        const key = name.toLowerCase();
        const existing = grouped.get(key);
        if (!existing) {
          grouped.set(key, { name, months: [m.month] });
        } else if (!existing.months.includes(m.month)) {
          existing.months.push(m.month);
        }
      }
    }
    for (const top of data.topModels) {
      const name = top.name.trim();
      if (!name || name === '—') continue;
      const key = name.toLowerCase();
      if (!grouped.has(key) && grouped.size < 8) {
        grouped.set(key, { name, months: [] });
      }
    }
    return Array.from(grouped.values())
      .slice(0, 12)
      .map((entry) => ({
        name: entry.name,
        badge: entry.months.length ? formatMonthRange(entry.months) : 'Top',
        bubble: entry.months.length
          ? `${formatMonthRange(entry.months)} 主力打卡 ✨`
          : '年度主力模型 ✨',
      }));
  }, [data.monthlyModels, data.topModels]);
  const equivalences = useMemo(() => buildEquivalences(S.apiUsd), [S.apiUsd]);
  const rateLabel = data.preview ? 'AI 闭环' : '主力模型';

  /* Soft marimba Web Audio */
  const ensureAudio = useCallback(() => {
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!actxRef.current || actxRef.current.state === 'closed') actxRef.current = new AC();
      if (actxRef.current.state === 'suspended') void actxRef.current.resume();
    } catch {
      // AudioContext unavailable
    }
  }, []);

  const tone = useCallback((f: number, t: OscillatorType = 'sine', d = 0.14, v = 0.055) => {
    if (!soundOnRef.current) return;
    try {
      const actx = actxRef.current;
      if (!actx || actx.state === 'closed') return;
      if (actx.state === 'suspended') void actx.resume();
      const o = actx.createOscillator();
      const g = actx.createGain();
      o.type = t;
      o.frequency.value = f;
      g.gain.setValueAtTime(v, actx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + d);
      o.connect(g);
      g.connect(actx.destination);
      o.start();
      o.stop(actx.currentTime + d + 0.01);
    } catch {
      // AudioContext unavailable
    }
  }, []);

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
    let cancelled = false;
    let timer: number | null = null;
    const tick = () => {
      if (cancelled || !soundOnRef.current) return;
      const night = curRef.current === 6;
      const n = LEAD[bstepRef.current % LEAD.length];
      if (n) {
        tone(440 * Math.pow(2, ((night ? n - 12 : n) - 69) / 12), 'triangle', night ? 0.28 : 0.18, 0.045);
      }
      bstepRef.current++;
      timer = window.setTimeout(tick, night ? 270 : 190);
    };
    tick();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [soundOn, tone]);

  useEffect(() => {
    return () => {
      soundOnRef.current = false;
      if (holdIntRef.current !== null) clearInterval(holdIntRef.current);
      if (actxRef.current) {
        void actxRef.current.close().catch(() => {});
        actxRef.current = null;
      }
    };
  }, []);

  /* Playful FX helpers */
  const burstSparks = useCallback((x: number, y: number, count = 14, spread = 76) => {
    const layer = fxRef.current;
    if (!layer) return;
    for (let i = 0; i < count; i++) {
      const s = document.createElement('i');
      s.className = 'fx-spark';
      const ang = ((Math.PI * 2) / count) * i + (Math.random() - 0.5) * 0.4;
      const dist = spread * (0.55 + Math.random() * 0.65);
      const sz = 6 + Math.random() * 6;
      s.style.cssText = `left:${x}px;top:${y}px;width:${sz}px;height:${sz}px;background:${FX_COLORS[i % FX_COLORS.length]};--tx:${(Math.cos(ang) * dist).toFixed(1)}px;--ty:${(Math.sin(ang) * dist - 12).toFixed(1)}px;--rot:${Math.round(Math.random() * 240 - 120)}deg`;
      layer.appendChild(s);
      window.setTimeout(() => s.remove(), 820);
    }
  }, []);

  const popBubble = useCallback((x: number, y: number, text: string) => {
    const layer = fxRef.current;
    if (!layer) return;
    const b = document.createElement('div');
    b.className = 'fx-float';
    b.textContent = text;
    b.style.left = `${x}px`;
    b.style.top = `${y - 24}px`;
    layer.appendChild(b);
    window.setTimeout(() => b.remove(), 1200);
  }, []);

  const coinRain = useCallback(() => {
    const layer = fxRef.current;
    if (!layer) return;
    const icons = ['🪙', '✨', '💎', '⚡'];
    for (let i = 0; i < 10; i++) {
      window.setTimeout(() => {
        if (!fxRef.current) return;
        const c = document.createElement('span');
        c.className = 'fx-coin';
        c.textContent = icons[i % icons.length];
        c.style.left = `${18 + Math.random() * 64}%`;
        c.style.top = `${18 + Math.random() * 16}%`;
        fxRef.current.appendChild(c);
        window.setTimeout(() => c.remove(), 1300);
      }, i * 80);
    }
  }, []);

  const spawnShootingStar = useCallback(() => {
    const card = nightCardRef.current;
    if (!card) return;
    const ss = document.createElement('span');
    ss.className = 'shoot-star';
    ss.style.cssText = `left:${15 + Math.random() * 35}%;top:${8 + Math.random() * 25}%`;
    card.appendChild(ss);
    window.setTimeout(() => ss.remove(), 800);
  }, []);

  const go = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(8, next));
      setCur(clamped);
      onSceneChange?.(clamped);
      if (clamped === 3) coinRain();
      if (clamped === 6) window.setTimeout(spawnShootingStar, 450);
      tone(520 + clamped * 25, 'sine', 0.08, 0.04);
    },
    [coinRain, onSceneChange, spawnShootingStar, tone],
  );

  // Keyboard & wheel navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (posterPreviewRef.current) return;
      if (['ArrowRight', 'ArrowDown', ' '].includes(e.key)) {
        e.preventDefault();
        go(curRef.current + 1);
      } else if (['ArrowLeft', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        go(curRef.current - 1);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [go]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (posterPreviewRef.current) return;
      e.preventDefault();
      if (Date.now() - wheelLockRef.current < 700 || Math.abs(e.deltaY) < 18) return;
      wheelLockRef.current = Date.now();
      go(curRef.current + (e.deltaY > 0 ? 1 : -1));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [go]);

  // Auto-lighting capsules & equivalence toys
  useEffect(() => {
    const t1 = window.setInterval(() => setMLit((n) => (n + 1) % Math.max(1, modelEntries.length)), 1200);
    const t2 = window.setInterval(() => setEqI((n) => (n + 1) % equivalences.length), 2400);
    return () => {
      clearInterval(t1);
      clearInterval(t2);
    };
  }, [modelEntries.length, equivalences.length]);

  // Gacha hold pointerup cleanup
  const celebratePersona = useCallback(
    (nextIdx: number) => {
      const nextP = matchedPersonas[nextIdx % matchedPersonas.length];
      const [x, y] = getStagePoint(stageRef.current, gachaOrbRef.current);
      burstSparks(x, y, 28, 120);
      popBubble(x, y - 30, `🎉 解锁 ${nextP.rarity}`);
    },
    [burstSparks, matchedPersonas, popBubble],
  );

  const stopHold = useCallback(() => {
    if (holdIntRef.current === null) return;
    clearInterval(holdIntRef.current);
    holdIntRef.current = null;
    setHolding(false);
    if (holdValRef.current > 10 && holdValRef.current < 100) {
      setPIdx((prev) => {
        const next = (prev + 1) % matchedPersonas.length;
        celebratePersona(next);
        return next;
      });
      tone(760, 'sine', 0.15, 0.06);
    }
    holdValRef.current = 0;
    setHoldVal(0);
  }, [celebratePersona, matchedPersonas.length, tone]);

  useEffect(() => {
    window.addEventListener('pointerup', stopHold);
    return () => window.removeEventListener('pointerup', stopHold);
  }, [stopHold]);

  const startHold = useCallback(() => {
    holdValRef.current = 0;
    setHoldVal(0);
    setHolding(true);
    holdIntRef.current = window.setInterval(() => {
      holdValRef.current += 8;
      const v = Math.min(100, holdValRef.current);
      setHoldVal(v);
      tone(400 + v * 5, 'triangle', 0.05, 0.04);
      if (holdValRef.current >= 100) {
        if (holdIntRef.current !== null) clearInterval(holdIntRef.current);
        holdIntRef.current = null;
        setHolding(false);
        holdValRef.current = 0;
        setHoldVal(0);
        setPIdx((prev) => {
          const next = (prev + 1) % matchedPersonas.length;
          celebratePersona(next);
          return next;
        });
        tone(880, 'sine', 0.22, 0.07);
      }
    }, 45);
  }, [celebratePersona, matchedPersonas.length, tone]);

  const handlePetClick = useCallback(
    (e: React.MouseEvent<HTMLSpanElement>, say: string, pitchIdx = 0) => {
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
      burstSparks(x, y, tap.count >= 5 ? 20 : 12, tap.count >= 5 ? 88 : 64);
      tone(660 + (pitchIdx % 4) * 90, 'triangle', 0.12, 0.055);
      if (onToggleTheme && tap.count === 3) {
        popBubble(x, y - 12, '再戳 2 下，压回 8-bit 像素… 👾');
      } else if (onToggleTheme && tap.count === 4) {
        popBubble(x, y - 12, '还差 1 下！👾');
      } else if (onToggleTheme && tap.count >= 5) {
        tap.count = 0;
        onToggleTheme(true);
      } else {
        popBubble(x, y - 12, say);
      }
    },
    [burstSparks, onToggleTheme, popBubble, tone],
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
        burstSparks(x, y + 8, 8, 42);
        popBubble(x + 28, y + 36, '再点 2 次切回 8-bit 像素 👾');
      } else if (tap.count === 4) {
        burstSparks(x, y + 8, 12, 50);
        popBubble(x + 28, y + 36, '还差 1 次！👾');
      } else if (tap.count >= 5) {
        tap.count = 0;
        burstSparks(x, y + 8, 18, 72);
        onToggleTheme(true);
      }
    },
    [burstSparks, onToggleTheme, popBubble],
  );

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    if (orb1Ref.current) orb1Ref.current.style.transform = `translate(${-x * 24}px,${-y * 20}px)`;
    if (orb2Ref.current) orb2Ref.current.style.transform = `translate(${x * 28}px,${y * 24}px)`;
    if (orb3Ref.current) orb3Ref.current.style.transform = `translate(${x * 18}px,${-y * 18}px)`;
    if (activeInnerRef.current) {
      activeInnerRef.current.style.transform = `rotateX(${(-y * 3).toFixed(2)}deg) rotateY(${(x * 3.5).toFixed(2)}deg)`;
    }
  }, []);

  const handleMouseLeave = useCallback(() => {
    if (activeInnerRef.current) activeInnerRef.current.style.transform = '';
  }, []);

  /* Declarative 3D Clay Heatmap geometry */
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
    const sh = 14;

    const shadowPts = [pBL, pBR, pFR, pFL].map((p) => `${f(p[0] + 4)},${f(p[1] + sh + 9)}`).join(' ');
    const plinthFront = `${f(pFL[0])},${f(pFL[1])} ${f(pFR[0])},${f(pFR[1])} ${f(pFR[0])},${f(pFR[1] + sh)} ${f(pFL[0])},${f(pFL[1] + sh)}`;
    const plinthRight = `${f(pFR[0])},${f(pFR[1])} ${f(pBR[0])},${f(pBR[1])} ${f(pBR[0])},${f(pBR[1] + sh)} ${f(pFR[0])},${f(pFR[1] + sh)}`;
    const plinthTop = `${f(pBL[0])},${f(pBL[1])} ${f(pBR[0])},${f(pBR[1])} ${f(pFR[0])},${f(pFR[1])} ${f(pFL[0])},${f(pFL[1])}`;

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
      fCol: string;
      rCol: string;
      tCol: string;
      label: string;
      estM: number;
      lvNum: number;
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
        const lvKey = isPeak ? 'peak' : (level as 0 | 1 | 2 | 3);
        const st = CLAY_PAL[lvKey];
        const h = heat?.height ?? (st.h + (isPeak || !level ? 0 : Math.round(seed * 8)));
        const [px, py] = proj(c, r);
        const BL = [px - ux - vx, py - vy];
        const BR = [px + ux - vx, py - vy];
        const FR = [px + ux + vx, py + vy];
        const FL = [px - ux + vx, py + vy];

        const estM = data.daily
          ? (data.daily[date] || 0) / 1e6
          : isPeak
            ? S.peakYi * 100
            : lvKey === 0
              ? 0
              : Math.round((mVal / 24) * (0.55 + seed * 0.9));
        const dayNum = data.daily ? Number(date.slice(8)) : Math.min(28, (c % 3) * 9 + r + 1);
        const label = isPeak
          ? `⭐ ${S.peakLabel} · 全年峰值 ${peakTok.formatted} Token`
          : `${mIdx + 1}月${String(dayNum).padStart(2, '0')}日 · ${
              data.daily ? (data.daily[date] ?? 0).toLocaleString('en-US') : estM >= 100 ? `${(estM / 100).toFixed(1)} 亿` : estM > 0 ? `${Math.round(estM)} M` : '休整日 0'
            } Token`;

        bars.push({
          key: `${r}-${c}`,
          delay: `${c * 14 + r * 18}ms`,
          front: `${f(FL[0])},${f(FL[1] - h)} ${f(FR[0])},${f(FR[1] - h)} ${f(FR[0])},${f(FR[1])} ${f(FL[0])},${f(FL[1])}`,
          right: `${f(FR[0])},${f(FR[1] - h)} ${f(BR[0])},${f(BR[1] - h)} ${f(BR[0])},${f(BR[1])} ${f(FR[0])},${f(FR[1])}`,
          top: `${f(BL[0])},${f(BL[1] - h)} ${f(BR[0])},${f(BR[1] - h)} ${f(FR[0])},${f(FR[1] - h)} ${f(FL[0])},${f(FL[1] - h)}`,
          fCol: st.f,
          rCol: st.r,
          tCol: st.t,
          label,
          estM,
          lvNum: lvKey === 'peak' ? 5 : lvKey,
        });
        if (isPeak) peakTopPos = [px, py - h];
      }
    }

    return { shadowPts, plinthFront, plinthRight, plinthTop, months, bars, peakTopPos };
  }, [data.daily, data.monthlyTokensM, data.peakTokens, S.peakDate, S.peakLabel, S.peakYi]);

  const litCount = litWins.filter(Boolean).length;
  const setInnerRef = (sceneIndex: number) => (el: HTMLDivElement | null) => {
    if (cur === sceneIndex) activeInnerRef.current = el;
  };

  return (
    <div
      className="annual-clay"
      ref={stageRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      <AnnualSprites theme="clay" />
      <div className="fx-layer" ref={fxRef} />
      <div className="clay-orb orb-1" ref={orb1Ref} />
      <div className="clay-orb orb-2" ref={orb2Ref} />
      <div className="clay-orb orb-3" ref={orb3Ref} />

      <header className="topbar">
        <div className="brand" onClick={handleLogoTap}>
          <svg className="brand-ico">
            <use href="#ico-juejin" />
          </svg>
          <span>稀土掘金</span>
        </div>
        <div className="top-actions">
          <a
            className="action activity-link"
            href={ANNUAL_ACTIVITY_SHARE_URL}
            target="_blank"
            rel="noopener noreferrer"
            title="分享领好礼"
            aria-label="分享领好礼"
            onClick={() => tone(880, 'sine', 0.16, 0.05)}
          >
            <IconGift size={17} stroke={2.3} />
            <span>分享领好礼</span>
          </a>
          {themeUnlocked && onToggleTheme && (
            <button
              className="action"
              type="button"
              aria-label="切回 8-bit 像素版"
              title="切回 8-bit 像素版"
              onClick={() => onToggleTheme(false)}
            >
              <PixelModeIcon />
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
        <section className={`scene${cur === 0 ? ' on' : ''}`}>
          <div className="inner" ref={setInnerRef(0)}>
            <div className="pet-row">
              <span className="pet" onClick={(e) => handlePetClick(e, '算力满格 💙', 0)}>
                <svg width="78" height="78">
                  <use href="#pet-yoyo" />
                </svg>
              </span>
              <span
                className="pet"
                style={{ animationDelay: '.4s' }}
                onClick={(e) => handlePetClick(e, '风扇起飞 🛫', 1)}
              >
                <svg width="92" height="92">
                  <use href="#pet-hawking" />
                </svg>
              </span>
              <span
                className="pet"
                style={{ animationDelay: '.8s' }}
                onClick={(e) => handlePetClick(e, '别戳我哈哈 ⚡', 2)}
              >
                <svg width="78" height="78">
                  <use href="#pet-click" />
                </svg>
              </span>
            </div>
            <div className="clay-num">{data.user.year}</div>
            <h1 className="title">AI 编程年度报告</h1>
            <p className="sub">
              {S.activeDays} 活跃日 · {S.sessions.toLocaleString()} 次对话 · {totalTok.formatted} Token
            </p>
            <button
              className="clay-btn"
              type="button"
              style={{ padding: '14px 32px', fontSize: 17 }}
              onClick={() => {
                go(1);
              }}
            >
              开启年度报告 ✨
            </button>
            <div className="cover-shortcuts">
              <button
                className="cover-shortcut result-shortcut"
                type="button"
                onClick={() => go(8)}
              >
                <IconTrophy size={15} stroke={2.3} />
                <span>直接看海报</span>
              </button>
              <button
                className="sound-shortcut"
                type="button"
                aria-pressed={soundOn}
                onClick={toggleSound}
              >
                {soundOn ? <VolumePlayingIcon /> : <VolumeMuteIcon />}
                <span>{soundOn ? '音效已开启' : '开启音效体验'}</span>
              </button>
            </div>
          </div>
        </section>

        {/* 02 Model Timeline */}
        <section className={`scene${cur === 1 ? ' on' : ''}`}>
          <div className="inner" ref={setInnerRef(1)}>
            <p className="title">{data.user.year} 追新过的模型宇宙</p>
            <div className="clay-num orange">
              <CountUpValue target={S.modelsTried} active={cur === 1} />
              <small>款</small>
            </div>
            <div className="model-ribbon">
              {modelEntries.map((m, i) => (
                <span
                  key={`${m.badge}-${m.name}-${i}`}
                  className={`m-capsule${mLit === i ? ' lit' : ''}`}
                  onClick={(e) => {
                    setMLit(i);
                    const [x, y] = getStagePoint(stageRef.current, e.currentTarget);
                    burstSparks(x, y, 10, 52);
                    popBubble(x, y - 10, m.bubble);
                    tone(740, 'sine', 0.1, 0.05);
                  }}
                >
                  <span className="m-badge">{m.badge}</span>
                  <span>{m.name}</span>
                </span>
              ))}
            </div>
            <AutoSlogan pool="timeline" data={data} active={cur === 1} onTone={() => tone(680, 'sine', 0.08, 0.04)} />
          </div>
        </section>

        {/* 03 Agents */}
        <section className={`scene${cur === 2 ? ' on' : ''}`}>
          <div className="inner" ref={setInnerRef(2)}>
            <p className="title">今年轮番上阵的 AI 搭子</p>
            <div className="clay clay-bar-box">
              <div className="clay-bar">
                {data.agents.map((a, i) => (
                  <div
                    key={a.id + i}
                    className={`clay-seg${pulsedAgent === i ? ' pulse' : ''}`}
                    style={
                      {
                        '--w': `${a.share}%`,
                        background: SEG_COLORS[i % 4],
                      } as CSSProperties
                    }
                  >
                    {a.share >= 10 ? `${a.share}%` : ''}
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
                      window.setTimeout(() => setPulsedAgent((c) => (c === i ? null : c)), 420);
                      const [x, y] = getStagePoint(stageRef.current, e.currentTarget);
                      burstSparks(x, y, 10, 48);
                      tone(620 + i * 110, 'triangle', 0.12, 0.05);
                    }}
                  >
                    <AnnualAgentIcon agent={a} size={18} />
                    {a.name} <b>{a.share}%</b>
                  </span>
                ))}
              </div>
            </div>
            <AutoSlogan pool="agents" data={data} active={cur === 2} onTone={() => tone(680, 'sine', 0.08, 0.04)} />
            <span className="pet" onClick={(e) => handlePetClick(e, '全员满编出动 🐙', 3)}>
              <svg width="74" height="74">
                <use href="#pet-hawking" />
              </svg>
            </span>
          </div>
        </section>

        {/* 04 Tokens */}
        <section className={`scene${cur === 3 ? ' on' : ''}`}>
          <div className="inner" ref={setInnerRef(3)}>
            <p className="title">
              全年烧掉{' '}
              <b style={{ color: 'var(--blue)' }}>
                <CountUpValue target={totalTok.value} decimals={totalTok.decimals} active={cur === 3} />
              </b>{' '}
              {totalTok.unit ? `${totalTok.unit} ` : ''}Token
            </p>
            <div className="clay-num gold">
              <CountUpValue target={S.apiUsd} active={cur === 3} usd duration={860} />
            </div>
            <div className="eq-cards">
              {equivalences.map((eq, i) => (
                <div
                  key={eq.title}
                  className={`eq-toy${eqI === i ? ' on' : ''}`}
                  onClick={(e) => {
                    const [x, y] = getStagePoint(stageRef.current, e.currentTarget);
                    burstSparks(x, y, 12, 56);
                    popBubble(x, y - 12, eq.sub);
                    tone(820, 'sine', 0.12, 0.055);
                  }}
                >
                  {eq.ico} <b>{eq.val}</b> {eq.title}
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 05 3D Clay Heatmap */}
        <section className={`scene${cur === 4 ? ' on' : ''}`}>
          <div className="inner" ref={setInnerRef(4)} style={{ gap: 12 }}>
            <h2 className="title">
              <span style={{ color: 'var(--blue)', fontFamily: 'var(--font-din)', fontSize: '1.35em' }}>
                <CountUpValue target={S.burnDays} active={cur === 4} />
              </span>{' '}
              天在烧 Token
            </h2>
            <div className="clay heat-wrap">
              <div className="heat-head">
                <span>{data.user.year} 全年算力天际线</span>
                <span className="heat-legend">
                  低
                  <i style={{ background: '#E6EEFB' }} />
                  <i style={{ background: '#9DC6FF' }} />
                  <i style={{ background: '#4D97FF' }} />
                  <i style={{ background: '#1F6FE5' }} />
                  高 · <i style={{ background: '#FFD245' }} /> 峰值
                </span>
              </div>
              <svg className="heat3d" viewBox="0 0 780 232">
                <polygon points={heatmap.shadowPts} fill="rgba(45,76,138,.08)" />
                <polygon points={heatmap.plinthFront} fill="#D8E6F9" />
                <polygon points={heatmap.plinthRight} fill="#C1D5F2" />
                <polygon points={heatmap.plinthTop} fill="#F3F7FE" />
                {heatmap.months.map((m) => (
                  <text
                    key={m.label}
                    x={m.x}
                    y={m.y}
                    textAnchor="middle"
                    fill="#7D8CA8"
                    fontSize="11.5"
                    fontWeight="700"
                    fontFamily="var(--font-din)"
                  >
                    {m.label}
                  </text>
                ))}
                {heatmap.bars.map((bar) => (
                  <g
                    key={bar.key}
                    className="jelly-bar"
                    style={{ '--d': bar.delay } as CSSProperties}
                    onMouseEnter={() => {
                      if (bar.estM > 0) tone(360 + bar.lvNum * 85, 'sine', 0.08, 0.028);
                      setHeatRead(bar.label);
                    }}
                    onClick={(e) => {
                      const [sx, sy] = getStagePoint(stageRef.current, e.currentTarget);
                      burstSparks(sx, sy, 8, 42);
                      tone(520 + bar.lvNum * 90, 'triangle', 0.1, 0.04);
                    }}
                  >
                    <polygon points={bar.front} fill={bar.fCol} />
                    <polygon points={bar.right} fill={bar.rCol} />
                    <polygon points={bar.top} fill={bar.tCol} />
                  </g>
                ))}
                {heatmap.peakTopPos && (
                  <g className="peak-flag">
                    <line
                      x1={heatmap.peakTopPos[0].toFixed(1)}
                      y1={(heatmap.peakTopPos[1] - 4).toFixed(1)}
                      x2={heatmap.peakTopPos[0].toFixed(1)}
                      y2={(heatmap.peakTopPos[1] - 20).toFixed(1)}
                      stroke="#DBA414"
                      strokeWidth="2"
                      strokeDasharray="2 2"
                    />
                    <rect
                      x={(heatmap.peakTopPos[0] - 58).toFixed(1)}
                      y={(heatmap.peakTopPos[1] - 44).toFixed(1)}
                      width="116"
                      height="24"
                      rx="12"
                      fill="#FFD44D"
                    />
                    <text
                      x={heatmap.peakTopPos[0].toFixed(1)}
                      y={(heatmap.peakTopPos[1] - 28).toFixed(1)}
                      textAnchor="middle"
                      fill="#5C3D00"
                      fontSize="11.5"
                      fontWeight="800"
                      fontFamily="var(--font-din)"
                    >
                      ⭐ {S.peakLabel} · {peakTok.formatted}
                    </text>
                  </g>
                )}
              </svg>
              <div className="heat-read">
                <span>{heatRead}</span>
                <span style={{ color: 'var(--orange-deep)' }}>连烧 {S.streakDays} 天 🔥</span>
              </div>
            </div>
            <AutoSlogan pool="heat" data={data} active={cur === 4} onTone={() => tone(680, 'sine', 0.08, 0.04)} />
          </div>
        </section>

        {/* 06 Model share */}
        <section className={`scene${cur === 5 ? ' on' : ''}`}>
          <div className="inner" ref={setInnerRef(5)}>
            <p className="title">{data.preview ? '你的代码，由 AI 闭环了' : '主力模型 Token 占比'}</p>
            <div className="clay-num">
              <CountUpValue target={S.shareRate} active={cur === 5} />
              <small>%</small>
            </div>
            <ModelShareBar
              data={data}
              theme="clay"
              onActivate={(bar) => {
                const [x, y] = getStagePoint(stageRef.current, bar);
                burstSparks(x, y, 16, 80);
                popBubble(x, y - 16, '单测全绿 · 直接合入 ✅');
                tone(784, 'triangle', 0.12, 0.055);
                window.setTimeout(() => tone(1046.5, 'sine', 0.18, 0.055), 90);
              }}
            />
            <AutoSlogan pool="auto" data={data} active={cur === 5} blue onTone={() => tone(680, 'sine', 0.08, 0.04)} />
            <span className="pet" onClick={(e) => handlePetClick(e, '单测全绿 ✅', 0)}>
              <svg width="74" height="74">
                <use href="#pet-yoyo" />
              </svg>
            </span>
          </div>
        </section>

        {/* 07 Midnight Plush Pillow */}
        <section className={`scene${cur === 6 ? ' on' : ''}`}>
          <div className="inner" ref={setInnerRef(6)}>
            <div
              className="night-clay"
              ref={nightCardRef}
              onClick={() => {
                spawnShootingStar();
                tone(987, 'sine', 0.14, 0.035);
              }}
            >
              {STARS.map(([l, t], i) => (
                <span
                  key={`${l}-${t}`}
                  className="star-dot"
                  style={{ left: `${l}%`, top: `${t}%`, animationDelay: `${i * 0.35}s` }}
                />
              ))}
              <div>
                <div className="win-box">
                  {litWins.map((isLit, i) => (
                    <div
                      key={i}
                      className={`win${isLit ? ' lit' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setLitWins((prev) => {
                          const next = [...prev];
                          next[i] = !next[i];
                          tone(next[i] ? 660 : 420, 'sine', 0.09, 0.04);
                          return next;
                        });
                      }}
                    />
                  ))}
                </div>
                <div style={{ fontSize: 12.5, color: '#9FB2D9', marginTop: 10, textAlign: 'center' }}>
                  点击窗户开关灯 · 点夜空放流星 · 亮 <b style={{ color: '#FFD44D' }}>{litCount}</b> 扇
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, position: 'relative', zIndex: 2 }}>
                <span style={{ fontFamily: 'var(--font-din)', color: '#FFD44D', fontSize: 14, fontWeight: 700 }}>
                  {S.lateDate} · 最晚活跃时段
                </span>
                <div style={{ fontFamily: 'var(--font-din)', fontSize: 78, fontWeight: 700, lineHeight: 0.92 }}>
                  {S.lateTime}
                </div>
                <span
                  className="pet"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={(e) => handlePetClick(e, '改完这行就睡 💤', 1)}
                >
                  <svg width="58" height="58">
                    <use href="#pet-yoyo" />
                  </svg>
                </span>
              </div>
            </div>
            <AutoSlogan pool="night" data={data} active={cur === 6} onTone={() => tone(680, 'sine', 0.08, 0.04)} />
          </div>
        </section>

        {/* 08 Hold-to-Gacha Persona Toy Machine */}
        <section className={`scene${cur === 7 ? ' on' : ''}`}>
          <div className="inner" ref={setInnerRef(7)}>
            <div className="clay gacha-card">
              <div
                className={`gacha-orb${holding ? ' shake' : ''}`}
                ref={gachaOrbRef}
                style={{ '--orb-bg': persona.bg } as CSSProperties}
              >
                <span className="pet" onClick={(e) => handlePetClick(e, '扭出 SSR ✨', 2)}>
                  <svg width="108" height="108">
                    <use href={persona.pet} />
                  </svg>
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <span style={{ fontFamily: 'var(--font-din)', fontSize: 13, fontWeight: 700, color: 'var(--blue)' }}>
                  {persona.rarity}
                </span>
                <h2 style={{ margin: 0, fontSize: 'clamp(28px,3.6vw,40px)', lineHeight: 1.18 }}>{persona.short}</h2>
                <p className="sub">
                  {activeMeme.label} · {activeMeme.note}
                </p>
                <div>
                  <button
                    className="clay-btn gold"
                    type="button"
                    style={{ padding: '11px 22px' }}
                    onPointerDown={startHold}
                  >
                    🎰 长按扭蛋 · 抽下一个匹配称号
                  </button>
                  <div className="hold-bar">
                    <div className="hold-fill" style={{ width: `${holdVal}%` }} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 09 Rich Bento Summary Share Poster */}
        <section className={`scene${cur === 8 ? ' on' : ''}`}>
          <div className="inner" ref={setInnerRef(8)}>
            <div className="clay sum-clay">
              <AnnualSprites theme="clay" prefix="poster-" />
              <div className="sum-head">
                <div className="brand">
                  <svg className="brand-ico">
                    <use href="#poster-ico-juejin" />
                  </svg>
                  <span>
                    @{data.user.handle} · {data.user.year}
                  </span>
                </div>
                <span className="sum-persona-pill">
                  <IconTrophy size={14} stroke={2.4} />
                  <span>{persona.short}</span>
                </span>
              </div>

              {data.insights && (
                <div style={{fontSize:14,lineHeight:1.5,overflowWrap:'anywhere'}}>
                  <strong>{data.insights.keywords.join(' · ')}</strong>
                </div>
              )}
              {/* Bento Row 1: Hero Token + Mini Heatmap | Active Days + Streak */}
              <div className="clay-bento-1">
                <div className="clay-tile hero">
                  <div className="clay-kicker">
                    <IconBolt size={14} stroke={2.4} />
                    <span>一共烧掉</span>
                  </div>
                  <div className="clay-hero-row">
                    <b className="clay-hero-val">{totalTok.formatted}</b>
                    <span className="clay-hero-unit">Token</span>
                  </div>
                  <div className="clay-mini-hm" aria-hidden="true">
                    {miniHeatmap.map((col, ci) => (
                      <div className="clay-mini-hm-col" key={ci}>
                        {col.map((lv, ri) => (
                          <i key={ri} className={`lv-${lv}`} />
                        ))}
                      </div>
                    ))}
                  </div>
                  <div className="clay-mini-hm-months">
                    <span>1月</span>
                    <span>4月</span>
                    <span>7月</span>
                    <span>10月</span>
                  </div>
                </div>

                <div className="clay-bento-stack">
                  <div className="clay-tile">
                    <div className="clay-kicker">
                      <IconCalendarStats size={14} stroke={2.2} />
                      <span>累计活跃</span>
                    </div>
                    <b className="clay-tile-val">{S.activeDays} 天</b>
                    <span className="clay-tile-sub">追新 {S.modelsTried} 款模型</span>
                  </div>
                  <div className="clay-tile warm">
                    <div className="clay-kicker">
                      <IconFlame size={14} stroke={2.2} />
                      <span>最长连烧</span>
                    </div>
                    <b className="clay-tile-val warm">{S.streakDays} 天</b>
                    <span className="clay-tile-sub">持续交付不停歇</span>
                  </div>
                </div>
              </div>

              {/* Bento Row 2: Valuation + Sessions | Top Agent Showcase */}
              <div className="clay-bento-2">
                <div className="clay-bento-stack">
                  <div className="clay-tile">
                    <div className="clay-kicker">
                      <IconCoin size={14} stroke={2.2} />
                      <span>算力估值</span>
                    </div>
                    <b className="clay-tile-val dark">{formatUsd(S.apiUsd)}</b>
                    <span className="clay-tile-sub">
                      {rateLabel} {S.shareRate}%
                    </span>
                  </div>
                  <div className="clay-tile">
                    <div className="clay-kicker">
                      <IconMessageDots size={14} stroke={2.2} />
                      <span>AI 会话</span>
                    </div>
                    <b className="clay-tile-val">{S.sessions.toLocaleString()} 次</b>
                    <span className="clay-tile-sub">全年狂开会话</span>
                  </div>
                </div>

                <div className="clay-tile agent">
                  <div className="clay-kicker">
                    <IconCpu size={14} stroke={2.2} />
                    <span>本命搭子</span>
                  </div>
                  <div className="clay-top-agent">
                    {data.agents[0] && (
                      <AnnualAgentIcon agent={data.agents[0]} size={24} className="clay-top-agent-ico" poster />
                    )}
                    <b className="clay-top-agent-name">{data.agents[0]?.name ?? 'AI Agent'}</b>
                    <span className="clay-top-agent-pct">{data.agents[0]?.share ?? 100}%</span>
                  </div>
                  {data.leadingModel && (
                    <p className="summary-leading-model">主力模型 · {data.leadingModel}</p>
                  )}
                  <div className="clay-bar" style={{ height: 12, padding: 2 }}>
                    {data.agents.map((a, i) => (
                      <div
                        key={a.id + i}
                        className="clay-seg"
                        style={{ '--w': `${a.share}%`, background: SEG_COLORS[i % 4] } as CSSProperties}
                      />
                    ))}
                  </div>
                  <div className="clay-agent-legend">
                    {data.agents.slice(0, 4).map((a, i) => (
                      <span key={a.id + i} className="clay-agent-item">
                        <i style={{ background: SEG_COLORS[i % 4] }} />
                        <span>
                          {a.name} <b>{a.share}%</b>
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* Bento Row 3: Midnight & Peak Strip */}
              <div className="clay-night-strip">
                <div className="clay-ns-item">
                  <IconMoonStars size={16} stroke={2.2} />
                  <span className="clay-ns-lbl">{S.lateDate} 最晚收工</span>
                  <b className="clay-ns-val">{S.lateTime}</b>
                </div>
                <div className="clay-ns-item">
                  <IconTrophy size={16} stroke={2.2} />
                  <span className="clay-ns-lbl">峰值 {S.peakLabel}</span>
                  <b className="clay-ns-val gold">{peakTok.formatted}</b>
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
                  <QrCodeSvg url={data.share.url} fg="#1F2A44" bg="#FFFFFF" accent="#2B84FF" rounded />
                  <svg className="qr-logo">
                    <use href="#poster-ico-juejin" />
                  </svg>
                </div>
              </div>
            </div>
            <div className="sum-actions">
              <button
                ref={saveBtnRef}
                className="clay-btn"
                type="button"
                onClick={async () => {
                  const [fx, fy] = getStagePoint(stageRef.current, saveBtnRef.current);
                  try {
                    const result = await saveAnnualPoster(
                      'clay',
                      data,
                      persona,
                      rateLabel,
                      `vibe-coding-${data.user.year}-${data.user.handle}-clay.png`,
                    );
                    if (result.mode === 'preview') {
                      setPosterPreviewUrl(result.dataUrl);
                      tone(987, 'sine', 0.18, 0.06);
                      return;
                    }
                  } catch {
                    popBubble(fx, fy - 14, '海报生成失败，请重试');
                    return;
                  }
                  burstSparks(fx, fy, 20, 90);
                  popBubble(fx, fy - 16, '海报已生成下载 🎉');
                  tone(987, 'sine', 0.18, 0.06);
                }}
              >
                <IconDownload size={17} stroke={2.4} />
                <span>保存海报</span>
              </button>
              {!isWeChat && (
                <button
                  ref={copyBtnRef}
                  className="clay-btn soft"
                  type="button"
                  onClick={async () => {
                    const fallbackTxt = `我的 ${data.user.year} 掘金 AI 编程年报：${totalTok.formatted} Token · ${persona.short}｜扫码生成你的：${data.share.url}`;
                    const mode = await copyAnnualPoster('clay', data, persona, rateLabel, fallbackTxt);
                    const [fx, fy] = getStagePoint(stageRef.current, copyBtnRef.current);
                    if (mode === 'error') {
                      popBubble(fx, fy - 14, '复制失败，请重试');
                      return;
                    }
                    setCopyState(mode);
                    burstSparks(fx, fy, 14, 68);
                    popBubble(fx, fy - 16, mode === 'image' ? '年终总结卡片已复制 🖼️' : '文案已复制 📋');
                    tone(880, 'sine', 0.18, 0.06);
                    window.setTimeout(() => setCopyState('idle'), 2000);
                  }}
                >
                  <IconCopy size={17} stroke={2.4} />
                  <span>
                    {copyState === 'image' ? '已复制' : copyState === 'text' ? '已复制文案' : '复制海报'}
                  </span>
                </button>
              )}
              <a
                className="clay-btn gold"
                href={ANNUAL_ACTIVITY_SHARE_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => tone(880, 'sine', 0.16, 0.05)}
              >
                <IconGift size={18} stroke={2.4} />
                <span>分享领好礼</span>
              </a>
              <button className="clay-btn soft" type="button" title="重看一遍" aria-label="重看一遍" onClick={() => go(0)}>
                <IconRefresh size={19} stroke={2.4} />
              </button>
            </div>
          </div>
        </section>
      </main>

      <PosterSavePreviewModal
        dataUrl={posterPreviewUrl}
        theme="clay"
        onClose={() => setPosterPreviewUrl(null)}
      />

      <footer className="bottombar">
        <button className="clay-btn soft mini-clay" type="button" disabled={cur === 0} onClick={() => go(cur - 1)}>
          ← 上一页
        </button>
        <div className="dots">
          {Array.from({ length: 9 }, (_, i) => (
            <i key={i} className={cur === i ? 'on' : ''} onClick={() => go(i)} />
          ))}
        </div>
        <button className="clay-btn mini-clay" type="button" disabled={cur === 8} onClick={() => go(cur + 1)}>
          下一页 →
        </button>
      </footer>
    </div>
  );
}
