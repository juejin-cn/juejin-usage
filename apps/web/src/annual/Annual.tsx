import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconArrowRight,
  IconChartBar,
  IconCheck,
  IconChevronDown,
  IconCopy,
  IconGift,
  IconRefresh,
  IconTerminal2,
} from '@tabler/icons-react';
import { Link, useLocation } from '@tanstack/react-router';
import { openJuejinAccountLogin } from '@/lib/juejin-client-link';
import pixel from './pixel.svg';
import clay from './clay.svg';
import './annual.css';
import { buildReportData, PREVIEW_REPORT_DATA, type AnnualReportApi } from './catalog';
import { fetchAnnualReport } from './annual-api';
import { PixelAnnual } from './PixelAnnual';
import { ClayAnnual } from './ClayAnnual';
import { ANNUAL_ACTIVITY_SHARE_URL, AnnualSprites, PxGiftIcon } from './shared';

import promptText from '../../../../docs/annual-prompt.md?raw';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; report: AnnualReportApi; userName: string }
  | { kind: 'unauthenticated' }
  | { kind: 'empty' }
  | { kind: 'error'; message: string };

const THEME_UNLOCK_KEY = 'annual-theme-unlocked';

export function Annual({ year }: { year: number }) {
  const search = useLocation({ select: (l) => l.searchStr });
  const urlSoft = useMemo(() => new URLSearchParams(search).get('theme') === 'clay', [search]);
  const preview = useMemo(() => new URLSearchParams(search).get('preview') === '1', [search]);
  const [soft, setSoft] = useState(urlSoft);
  const [themeUnlocked, setThemeUnlocked] = useState(() => {
    if (urlSoft) return true;
    try {
      return window.sessionStorage.getItem(THEME_UNLOCK_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [sceneIdx, setSceneIdx] = useState(0);
  const [themeToast, setThemeToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setSoft(urlSoft);
    if (urlSoft) setThemeUnlocked(true);
  }, [urlSoft]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const handleToggleTheme = useCallback(
    (fromEasterEgg = false) => {
      const next = !soft;
      setSoft(next);
      setThemeUnlocked(true);
      try {
        window.sessionStorage.setItem(THEME_UNLOCK_KEY, '1');
      } catch {
        // ignore storage errors
      }
      const nextUrl = new URL(window.location.href);
      if (next) nextUrl.searchParams.set('theme', 'clay');
      else nextUrl.searchParams.delete('theme');
      window.history.replaceState(
        window.history.state,
        '',
        nextUrl.pathname + nextUrl.search + nextUrl.hash,
      );
      if (fromEasterEgg) {
        setThemeToast(next ? '🎨 彩蛋解锁 · 已揉成 3D 软陶版' : '👾 已切回 8-bit 像素版');
        if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = window.setTimeout(() => setThemeToast(null), 2600);
      }
    },
    [soft],
  );

  return (
    <main
      className={`yr-background ${soft ? 'yr-background-clay' : ''} grid min-h-dvh place-items-center pt-5 pb-10 max-[761px]:pt-3 max-[761px]:pb-5`}
    >
      <div className="relative h-[min(880px,calc(100dvh-60px))] min-h-[560px] w-[calc(100%-32px)] max-w-[1200px] overflow-hidden max-[761px]:h-[calc(100dvh-32px)] max-[761px]:w-[calc(100%-16px)]">
        <AnnualContent
          key={year}
          year={year}
          soft={soft}
          preview={preview}
          sceneIdx={sceneIdx}
          onSceneChange={setSceneIdx}
          themeUnlocked={themeUnlocked}
          onToggleTheme={handleToggleTheme}
        />
        {themeToast && (
          <div className={`annual-theme-toast${soft ? ' clay' : ''}`} role="status" aria-live="polite">
            {themeToast}
          </div>
        )}
      </div>
    </main>
  );
}

function AnnualContent({
  year,
  soft,
  preview,
  sceneIdx,
  onSceneChange,
  themeUnlocked,
  onToggleTheme,
}: {
  year: number;
  soft: boolean;
  preview: boolean;
  sceneIdx: number;
  onSceneChange: (idx: number) => void;
  themeUnlocked: boolean;
  onToggleTheme: (fromEasterEgg?: boolean) => void;
}) {
  const syncPrompt = promptText.trim().replaceAll('2026', String(year));
  const buttonClass = soft ? 'clay-btn' : 'px-btn';
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'manual'>('idle');
  const promptPreview = useRef<HTMLDetailsElement>(null);
  const copyResetTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(copyResetTimer.current), []);

  const triggerReload = useCallback(() => {
    setState({ kind: 'loading' });
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    if (preview) return;
    const controller = new AbortController();
    void fetchAnnualReport(year, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.kind === 'ok') {
        setState({ kind: 'ready', report: result.report, userName: result.userName });
      } else if (result.kind === 'unauthenticated') {
        setState({ kind: 'unauthenticated' });
      } else if (result.kind === 'empty') {
        setState({ kind: 'empty' });
      } else {
        setState({ kind: 'error', message: result.message });
      }
    });
    return () => controller.abort();
  }, [preview, reloadKey, year]);

  // Re-check automatically when returning from Juejin login tab or when Settings updates identity
  useEffect(() => {
    if (preview) return;
    const onRefresh = (event?: Event) => {
      if (
        (event?.type === 'tud:api-identity-changed' && state.kind === 'ready') ||
        state.kind === 'unauthenticated' ||
        state.kind === 'empty' ||
        state.kind === 'error'
      ) {
        setReloadKey((k) => k + 1);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onRefresh();
    };
    window.addEventListener('focus', onRefresh);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('tud:api-identity-changed', onRefresh);
    return () => {
      window.removeEventListener('focus', onRefresh);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('tud:api-identity-changed', onRefresh);
    };
  }, [preview, state.kind]);

  const reportData = useMemo(() => {
    if (preview)
      return year === 2026
        ? PREVIEW_REPORT_DATA
        : (JSON.parse(
            JSON.stringify(PREVIEW_REPORT_DATA).replaceAll('2026', String(year)),
          ) as typeof PREVIEW_REPORT_DATA);
    if (state.kind !== 'ready') return null;
    return buildReportData(state.report, state.userName);
  }, [preview, state, year]);

  if (reportData) {
    return soft ? (
      <ClayAnnual
        data={reportData}
        initialScene={sceneIdx}
        onSceneChange={onSceneChange}
        themeUnlocked={themeUnlocked}
        onToggleTheme={onToggleTheme}
      />
    ) : (
      <PixelAnnual
        data={reportData}
        initialScene={sceneIdx}
        onSceneChange={onSceneChange}
        themeUnlocked={themeUnlocked}
        onToggleTheme={onToggleTheme}
      />
    );
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(syncPrompt);
      window.clearTimeout(copyResetTimer.current);
      setCopyStatus('copied');
      copyResetTimer.current = window.setTimeout(() => setCopyStatus('idle'), 2000);
    } catch {
      window.clearTimeout(copyResetTimer.current);
      setCopyStatus('manual');
      const details = promptPreview.current;
      if (details) {
        details.open = true;
        const input = details.querySelector('textarea');
        input?.focus();
        input?.select();
      }
    }
  }

  const heading =
    state.kind === 'loading'
      ? '正在读取年度用量…'
      : state.kind === 'unauthenticated'
        ? '登录后查看个人年报'
        : state.kind === 'empty'
          ? `${year} 年度总结尚未生成`
          : state.kind === 'error'
            ? state.message || '年报读取失败，请稍后重试'
            : '正在读取年度用量…';

  return (
    <div className={'yr ' + (soft ? 'yr-clay' : 'yr-pixel')}>
      <AnnualSprites theme={soft ? 'clay' : 'pixel'} />
      <header className="yr-topbar">
        <div className="yr-brand">
          <svg aria-hidden="true"><use href="#ico-juejin" /></svg>
          <span>稀土掘金</span>
        </div>
        <a
          className="yr-share-link"
          href={ANNUAL_ACTIVITY_SHARE_URL}
          target="_blank"
          rel="noopener noreferrer"
          title="分享领好礼"
        >
          {soft ? <IconGift size={16} stroke={2.3} /> : <PxGiftIcon size={15} />}
          <span>分享领好礼</span>
        </a>
      </header>
      <section className="yr-entry" aria-labelledby="annual-entry-title">
        <img className="yr-pets" alt="" src={soft ? clay : pixel} />
        <header className="yr-entry-header">
          <p className="yr-edition">VibeCoding <span>{year}</span></p>
          <h1 id="annual-entry-title">{heading}</h1>
          <div className="yr-entry-links">
            {state.kind === 'unauthenticated' && (
              <button className={buttonClass} type="button" onClick={openJuejinAccountLogin}>
                登录掘金
              </button>
            )}
            <Link className={buttonClass + ' soft'} to="/dashboard">
              <IconChartBar size={18} /> 返回我的用量
            </Link>
          </div>
        </header>
        {(state.kind === 'unauthenticated' || state.kind === 'empty') && (
          <div className="yr-prompt">
            <h2>生成年报</h2>
            <p>复制提示词，粘贴到能运行终端命令的 AI 编程助手。生成后回到此页，点击「重新读取」。</p>
            <div className="yr-prompt-actions">
              <button
                className={state.kind === 'empty' ? buttonClass : buttonClass + ' soft'}
                type="button"
                onClick={copyPrompt}
              >
                {copyStatus === 'copied' ? <IconCheck size={18} /> : <IconCopy size={18} />}
                {copyStatus === 'copied' ? '已复制' : '复制提示词'}
              </button>
            </div>
            <details className="yr-prompt-preview" ref={promptPreview}>
              <summary>
                <span><IconTerminal2 size={19} aria-hidden="true" /> 查看提示词</span>
                <IconChevronDown className="yr-prompt-chevron" size={17} aria-hidden="true" />
              </summary>
              <textarea readOnly aria-label="年报生成提示词" value={syncPrompt} rows={8} />
            </details>
            <span className={copyStatus === 'manual' ? 'yr-copy-help' : 'sr-only'} role="status">
              {copyStatus === 'manual' ? '请手动复制已选中的提示词' : copyStatus === 'copied' ? '提示词已复制' : ''}
            </span>
          </div>
        )}
        {state.kind !== 'loading' && (
          <div className="yr-entry-links">
            <a className={buttonClass + ' soft'} href={'?preview=1&theme=' + (soft ? 'clay' : 'pixel')}>
              预览年报 <IconArrowRight size={16} />
            </a>
            <button className={buttonClass + ' soft'} type="button" onClick={triggerReload}>
              <IconRefresh size={16} /> 重新读取
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
