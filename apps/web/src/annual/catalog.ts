/**
 * Vibe Coding 2026 · Production Data & 1,000-User Personalization Catalog
 * Pure TypeScript data, matching rules, and self-contained ISO QR Code generator.
 */

export type RankItem = { name: string; tokens: number };

type Insights = import('zod').infer<typeof import('./annual-schema').insights>;
export interface AnnualReportApi {
  year?:number;
  insights?: Insights;
  tokens: number;
  sessions: number;
  usd: number;
  streak: number;
  activeDays: number;
  daily: Record<string, number>;
  longestModelDays: number;
  latest: { day: string; time: string } | null;
  peak: RankItem | null;
  modelCount: number;
  models: RankItem[];
  tools: RankItem[];
  months: { tokens: number; model: string | null }[];
}

export interface AnnualSummary {
  activeDays: number;
  burnDays: number;
  sessions: number;
  totalProjects?: number;
  streakDays: number;
  totalTokens: number;
  tokensYi: number;
  apiUsd: number;
  autoRate?: number;
  shareRate: number;
  lateDate: string;
  lateTime: string;
  lateHour: number;
  peakDate: string;
  peakLabel: string;
  peakTokens: number;
  peakYi: number;
  modelsTried: number;
  longestModelDays: number;
}

export interface TokenDisplay {
  value: number;
  unit: string;
  decimals: number;
  formatted: string;
}

export function splitTokenDisplay(tokens: number): TokenDisplay {
  const safe = Math.max(0, Number.isFinite(tokens) ? tokens : 0);
  if (safe >= 1e8) {
    const raw = safe / 1e8;
    const decimals = raw >= 100 ? 0 : raw >= 10 ? 1 : 2;
    const value = Number(raw.toFixed(decimals));
    return {
      value,
      unit: '亿',
      decimals,
      formatted: `${value.toLocaleString('en-US', { maximumFractionDigits: decimals })} 亿`,
    };
  }
  if (safe >= 1e4) {
    const raw = safe / 1e4;
    const decimals = raw >= 100 ? 0 : 1;
    const value = Number(raw.toFixed(decimals));
    return {
      value,
      unit: '万',
      decimals,
      formatted: `${value.toLocaleString('en-US', { maximumFractionDigits: decimals })} 万`,
    };
  }
  const value = Math.round(safe);
  return {
    value,
    unit: '',
    decimals: 0,
    formatted: value.toLocaleString('en-US'),
  };
}

export function formatUsd(usd: number): string {
  const safe = Math.max(0, Number.isFinite(usd) ? usd : 0);
  if (safe >= 100 || Number.isInteger(safe)) {
    return `$${Math.round(safe).toLocaleString('en-US')}`;
  }
  return `$${safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export interface AnnualMonthModel {
  month: number;
  models: string[];
  note: string;
}

export interface AnnualAgent {
  id: string;
  name: string;
  share: number;
  color?: string;
  icon: string;
}

export interface AnnualShareInfo {
  url: string;
  displayUrl: string;
  ctaTitle: string;
  ctaSub: string;
}

export interface AnnualReportData {
  insights?: Insights;
  preview?: boolean;
  user: {
    handle: string;
    year: number;
  };
  share: AnnualShareInfo;
  daily?: Record<string, number>;
  peakTokens?: number;
  topModels: RankItem[];
  leadingModel: string;
  summary: AnnualSummary;
  monthlyModels: AnnualMonthModel[];
  agents: AnnualAgent[];
  monthlyTokensM: number[];
  activeByMonth?: number[];
}

export interface Persona {
  id: string;
  match: (d: AnnualReportData) => boolean;
  line1: string;
  line2: string;
  short: string;
  pet: string;
  bg: string;
  say: string;
  rarity: string;
  no: string;
  seal: string;
  tags: (d: AnnualReportData) => string[];
  stats: [string, number][];
}

export interface MemeItem {
  id: string;
  match: (d: AnnualReportData) => boolean;
  label: string;
  note: string;
}

export interface EquivalenceItem {
  ico: string;
  title: string;
  val: string;
  sub: string;
}

export type SloganPoolName = 'timeline' | 'agents' | 'heat' | 'auto' | 'night';

const DEFAULT_SHARE: AnnualShareInfo = {
  url: 'https://juejin.cn/aiusage/2026',
  displayUrl: 'juejin.cn/aiusage/2026',
  ctaTitle: '扫码生成你的 2026 年报',
  ctaSub: '测测你烧了多少亿 Token · 领专属掘金战绩海报',
};

export const PREVIEW_REPORT_DATA: AnnualReportData = {
  preview: true,
  user: {
    handle: 'juejin',
    year: 2026,
  },
  share: DEFAULT_SHARE,
  topModels: [
    { name: 'Claude Opus 4.7', tokens: 3850000000 },
    { name: 'GPT-5.5', tokens: 2960000000 },
    { name: 'MiniMax-M3', tokens: 2040000000 },
    { name: 'DeepSeek-V4', tokens: 1770000000 },
    { name: 'Gemini 3 Pro', tokens: 960000000 },
  ],
  leadingModel: 'AI 读仓 · 编码 · 自测 86%',
  summary: {
    activeDays: 197,
    burnDays: 191,
    sessions: 2008,
    totalProjects: 306,
    streakDays: 69,
    totalTokens: 13_700_000_000,
    tokensYi: 137,
    apiUsd: 3678,
    autoRate: 86,
    shareRate: 86,
    lateDate: '2026.07.26',
    lateTime: '03:52',
    lateHour: 3,
    peakDate: '2026-12-01',
    peakLabel: '12/01',
    peakTokens: 630_000_000,
    peakYi: 6.3,
    modelsTried: 23,
    longestModelDays: 47,
  },
  monthlyModels: [
    { month: 1, models: ['Claude 3.7', 'DeepSeek-R1'], note: '开年还在适应推理链，终端 Agent 刚开始露头。' },
    { month: 2, models: ['GPT-5.3-Codex', 'MiniMax-M2.5', 'Gemini 3.1 Pro'], note: '2 月模型大乱斗，一周换三家，收藏夹彻底失控。' },
    { month: 3, models: ['GPT-5.4', 'MiniMax-M2.7'], note: '上下文越拉越长，长文件重构终于不再失忆。' },
    { month: 4, models: ['Claude 4 Sonnet', 'Qwen3-Coder'], note: '开源与闭源同台竞技，本地与云端一起开火。' },
    { month: 5, models: ['Codex CLI', 'Gemini 3.5 Flash'], note: '5 月正式起飞，命令行里敲需求成为日常肌肉记忆。' },
    { month: 6, models: ['Claude Code', 'Kimi-K2'], note: '终端 Agent Loop 彻底赢了，浏览器文档标签开始积灰。' },
    { month: 7, models: ['GPT-5.4-Pro', 'GLM-4.6'], note: '盛夏深夜排雷季，复杂架构讨论全靠大模型兜底。' },
    { month: 8, models: ['Claude 4.5 Sonnet', 'DeepSeek-V3.2'], note: '代码生成速度追上思路，审 PR 成了新瓶颈。' },
    { month: 9, models: ['Qoder-Agent', 'Cursor-2.0'], note: 'MCP 工具链全面打通，数据库和 Git 全部直连。' },
    { month: 10, models: ['Codex-Max', 'MiniMax-M3'], note: '金秋算力狂飙月，单月 Token 消耗冲上新台阶。' },
    { month: 11, models: ['Claude Opus 4.5', 'Gemini 4'], note: '旗舰模型齐发，多 Agent 协同成为你的默认工作流。' },
    { month: 12, models: ['GPT-5.5', 'DeepSeek-R2'], note: '12/01 创下 6.3 亿单日峰值，给 2026 画上滚烫句号。' },
  ],
  agents: [
    { id: 'codex', name: 'Codex', share: 49, color: '#111318', icon: '#ico-codex' },
    { id: 'claude', name: 'Claude Code', share: 42, color: '#D97757', icon: '#ico-claude' },
    { id: 'qoder', name: 'Qoder', share: 4, color: '#1F80FF', icon: '#ico-qoder' },
    { id: 'other', name: '其他', share: 5, color: '#B4BAC6', icon: '#ico-juejin' },
  ],
  monthlyTokensM: [0, 0, 0, 0, 10.9, 198.8, 810.4, 832.1, 971.9, 2985.9, 3921.6, 3926.8],
  activeByMonth: [0, 0, 0, 0, 14, 24, 27, 28, 29, 28, 29, 14],
};

const ROUTING_TAG_RE = /:(?:free|nitro|floor|online|exacto|extended)$/i;

/** Strip leading provider/router scopes like `auto/deepseek-v4.1-flash` or `openrouter/anthropic/claude-sonnet-4`. */
export function normalizeAnnualModelName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  const base = trimmed.split('/').filter(Boolean).at(-1) ?? trimmed;
  return base.replace(ROUTING_TAG_RE, '') || base;
}

export function mergeAnnualModels(models: RankItem[]): RankItem[] {
  const grouped = new Map<string, { name: string; topEntryTokens: number; tokens: number }>();
  for (const item of models) {
    if (item.tokens <= 0) continue;
    const displayName = normalizeAnnualModelName(item.name);
    if (!displayName) continue;
    const key = displayName.toLowerCase();
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, { name: displayName, topEntryTokens: item.tokens, tokens: item.tokens });
    } else {
      existing.tokens += item.tokens;
      if (item.tokens > existing.topEntryTokens) {
        existing.name = displayName;
        existing.topEntryTokens = item.tokens;
      }
    }
  }
  return Array.from(grouped.values())
    .map(({ name, tokens }) => ({ name, tokens }))
    .sort((a, b) => b.tokens - a.tokens);
}

export function buildReportData(report: AnnualReportApi, handle: string): AnnualReportData {
  const year = report.year ?? 2026;
  const totalTokens = Math.max(0, report.tokens || 0);
  const peak = report.peak ?? { name: year+'-01-01', tokens: 0 };
  const positiveRawModels = report.models.filter((m) => m.tokens > 0);
  const mergedModels = mergeAnnualModels(positiveRawModels);
  const mergedDuplicates = Math.max(0, positiveRawModels.length - mergedModels.length);
  const topModels = mergedModels.slice(0, 5);
  const top = topModels[0] ?? { name: 'AI 模型', tokens: totalTokens };
  const rawTools = report.tools?.length ? report.tools : [{ name: 'AI Agent', tokens: totalTokens }];
  const tools = rawTools.slice(0, 4);
  if (rawTools.length > 4) {
    tools[3] = {
      name: '其他',
      tokens: rawTools.slice(3).reduce((sum, t) => sum + t.tokens, 0),
    };
  }
  const shareRate = totalTokens > 0 ? Math.min(100, Math.round((100 * top.tokens) / totalTokens)) : 0;
  const rawLateHour = report.latest?.time ? Number(report.latest.time.slice(0, 2)) : NaN;
  const lateHour = Number.isFinite(rawLateHour) ? rawLateHour : 22;

  const normalizedMonths = Array.from({ length: 12 }, (_, i) => {
    const m = report.months?.[i];
    const modelName = m?.model ? normalizeAnnualModelName(m.model) : '';
    return {
      month: i + 1,
      models: [modelName || '—'],
      note: m?.tokens ? `${m.tokens.toLocaleString()} Token` : '本月暂无记录',
      tokensM: (m?.tokens ?? 0) / 1e6,
    };
  });

  return {
    preview: false,
    user: { handle: handle || '掘友', year },
    insights: report.insights,
    share: {...DEFAULT_SHARE,url:'https://juejin.cn/aiusage/'+year,displayUrl:'juejin.cn/aiusage/'+year,ctaTitle:'扫码生成你的 '+year+' 年报'},
    daily: report.daily,
    peakTokens: Math.max(1, peak.tokens),
    topModels,
    leadingModel: top.name,
    summary: {
      activeDays: report.activeDays || 0,
      burnDays: report.activeDays || 0,
      sessions: report.sessions || 0,
      streakDays: report.streak || 0,
      totalTokens,
      tokensYi: Number((totalTokens / 1e8).toFixed(2)),
      apiUsd: Number((report.usd || 0).toFixed(2)),
      shareRate,
      lateDate: report.latest?.day ? report.latest.day.replaceAll('-', '.') : String(year),
      lateTime: report.latest?.time ?? '—',
      lateHour,
      peakDate: peak.name,
      peakLabel: peak.name.length >= 10 ? peak.name.slice(5).replace('-', '/') : peak.name,
      peakTokens: peak.tokens,
      peakYi: Number((peak.tokens / 1e8).toFixed(2)),
      modelsTried: report.modelCount
        ? Math.max(mergedModels.length, report.modelCount - mergedDuplicates)
        : mergedModels.length,
      longestModelDays: report.longestModelDays || 0,
    },
    monthlyModels: normalizedMonths.map(({ month, models, note }) => ({ month, models, note })),
    monthlyTokensM: normalizedMonths.map((m) => m.tokensM),
    agents: tools.map((t) => {
      const normalized = t.name.trim().toLowerCase();
      const id =
        t.name === '其他' || normalized === 'other'
          ? 'other'
          : normalized === 'claude-code' || normalized.startsWith('claude')
            ? 'claude'
            : normalized;
      const icon = ['codex', 'claude', 'qoder', 'cursor'].includes(id)
        ? `#ico-${id}`
        : '#ico-juejin';
      return {
        id,
        icon,
        name: t.name,
        share: totalTokens > 0 ? Number(((100 * t.tokens) / totalTokens).toFixed(1)) : 0,
      };
    }),
  };
}

export function hashHandle(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const PERSONAS: Persona[] = [
  {
    id: 'token-tycoon',
    match: (d) => d.summary.tokensYi >= 100,
    line1: '亿级算力', line2: '终端包工头', short: '亿级算力终端包工头',
    pet: '#pet-hawking', bg: '#FFF1E2', say: '风扇起飞 🛫',
    rarity: 'UR · 亿级俱乐部', no: 'NO. 2026-UR01', seal: 'TOKEN TYCOON',
    tags: (d) => [`#${d.summary.tokensYi}亿Token`, `#$${d.summary.apiUsd.toLocaleString()}估值`, `#峰值${d.summary.peakYi}亿`],
    stats: [['算力值', 99], ['吞吐量', 96], ['抗限流', 91]],
  },
  {
    id: 'multi-repo',
    match: (d) => (d.summary.totalProjects ?? 0) >= 150,
    line1: '多仓穿梭', line2: '开荒架构师', short: '多仓穿梭开荒架构师',
    pet: '#pet-click', bg: '#E2FAF1', say: '切仓如切菜 ⚡',
    rarity: 'SSR · 多线开荒', no: 'NO. 2026-SSR2', seal: 'MULTI-REPO PRO',
    tags: (d) => [`#${d.summary.totalProjects ?? 0}个目录`, '#多线并行', '#灵感捕手'],
    stats: [['开荒力', 98], ['切换速', 95], ['上下文', 87]],
  },
  {
    id: 'model-radar',
    match: (d) => (d.summary.modelsTried || 0) >= 15,
    line1: '模型首发', line2: '追新雷达站', short: '模型首发追新雷达站',
    pet: '#pet-hawking', bg: '#FFF6D6', say: '又发新模型了?',
    rarity: 'SSR · 追新狂魔', no: 'NO. 2026-RADR', seal: 'EARLY ADOPTER',
    tags: (d) => [`#${d.summary.modelsTried}款模型`, '#首发必测', '#永不落伍'],
    stats: [['追新速', 99], ['测评力', 94], ['专一度', 38]],
  },
  {
    id: 'agentic-lead',
    match: (d) => (d.summary.autoRate ?? d.summary.shareRate) >= 80,
    line1: '首席氛围', line2: '护栏架构师', short: '首席氛围护栏架构师',
    pet: '#pet-yoyo', bg: '#E4F0FF', say: '只管验收 ✨',
    rarity: 'SSR · 主驾交接', no: 'NO. 2026-CVO', seal: 'AGENTIC LEAD',
    tags: (d) => [`#${d.summary.autoRate ?? d.summary.shareRate}%托管率`, '#Context工程', '#测试门禁'],
    stats: [['委托度', 96], ['架构力', 93], ['松弛感', 98]],
  },
  {
    id: 'night-guardrail',
    match: (d) => d.summary.lateHour >= 2 && d.summary.lateHour <= 5,
    line1: '凌晨三点', line2: '代码守夜人', short: '凌晨三点代码守夜人',
    pet: '#pet-yoyo', bg: '#E7EEFF', say: '改完这行就睡 🌙',
    rarity: 'SR+ · 深夜排雷', no: 'NO. 2026-NITE', seal: 'NIGHT WATCH',
    tags: (d) => [`#${d.summary.lateTime}收工`, `#${d.summary.streakDays}天连烧`, '#单灯守夜'],
    stats: [['熬夜力', 97], ['排雷力', 92], ['睡眠值', 26]],
  },
  {
    id: 'swarm-captain',
    match: (d) => d.agents.length >= 4,
    line1: '多端 Agent', line2: '蜂群调度长', short: '多端 Agent 蜂群调度长',
    pet: '#pet-hawking', bg: '#FFF1E2', say: '全员出动 🐙',
    rarity: 'SSR · 多端协同', no: 'NO. 2026-SWRM', seal: 'SWARM CAPTAIN',
    tags: (d) => [`#${d.agents.length}类Agent`, `#${d.agents[0]?.name} ${d.agents[0]?.share}%`, '#终端原生'],
    stats: [['调度力', 97], ['并发度', 95], ['切模速', 91]],
  },
  {
    id: 'streak-engine',
    match: (d) => d.summary.streakDays >= 45,
    line1: '全勤连烧', line2: '上下文饲养员', short: '全勤连烧上下文饲养员',
    pet: '#pet-click', bg: '#E2FAF1', say: '日更不停 🔥',
    rarity: 'SR+ · 持续交付', no: 'NO. 2026-STRK', seal: 'STREAK ENGINE',
    tags: (d) => [`#连烧${d.summary.streakDays}天`, `#活跃${d.summary.activeDays}天`, '#铁人节奏'],
    stats: [['续航力', 98], ['稳定度', 96], ['摸鱼率', 19]],
  },
  {
    id: 'mid-alchemist',
    match: (d) => d.summary.tokensYi >= 15 && d.summary.tokensYi < 100,
    line1: '千万级', line2: '效率炼金师', short: '千万级效率炼金师',
    pet: '#pet-hawking', bg: '#FFF6D6', say: '精准控本 ⚖️',
    rarity: 'SR · 性价比之王', no: 'NO. 2026-ALCH', seal: 'EFFICIENCY PRO',
    tags: (d) => [`#${d.summary.tokensYi}亿Token`, '#高信噪比', '#精准提问'],
    stats: [['信噪比', 95], ['产出率', 92], ['控本力', 94]],
  },
  {
    id: 'sniper-coder',
    match: (d) => d.summary.tokensYi < 15,
    line1: '轻量精准', line2: '一击必杀侠', short: '轻量精准一击必杀侠',
    pet: '#pet-click', bg: '#E2FAF1', say: '一发入魂 🎯',
    rarity: 'R+ · 极简狙击', no: 'NO. 2026-SNIP', seal: 'PRECISION CODER',
    tags: (d) => [`#${d.summary.sessions}次会话`, '#不废话', '#指哪打哪'],
    stats: [['精准度', 97], ['克制力', 95], ['手速', 88]],
  },
  {
    id: 'monorepo-anchor',
    match: (d) => d.summary.totalProjects !== undefined && d.summary.totalProjects <= 20,
    line1: '单仓深耕', line2: '定海神针手', short: '单仓深耕定海神针手',
    pet: '#pet-yoyo', bg: '#E4F0FF', say: '稳如磐石 ⚓',
    rarity: 'SR · 长期主义', no: 'NO. 2026-CORE', seal: 'DEEP BUILDER',
    tags: (d) => [`#${d.summary.totalProjects ?? 0}个仓库`, '#深度打磨', '#拒绝烂尾'],
    stats: [['专注度', 99], ['完成率', 96], ['代码味', 92]],
  },
  {
    id: 'hybrid-craft',
    match: (d) => (d.summary.autoRate ?? d.summary.shareRate) < 80,
    line1: '人机双核', line2: '手搓共舞师', short: '人机双核手搓共舞师',
    pet: '#pet-click', bg: '#E2FAF1', say: '核心我来写 ⌨️',
    rarity: 'SR · 双核驱动', no: 'NO. 2026-DUAL', seal: 'HYBRID CRAFT',
    tags: (d) => [`#${d.summary.autoRate ?? d.summary.shareRate}%AI协作`, '#人机合一', '#掌控感'],
    stats: [['掌控力', 96], ['审美力', 94], ['手搓速', 91]],
  },
  {
    id: 'loyal-artisan',
    match: (d) => d.agents.length <= 2 || (d.agents[0]?.share ?? 0) >= 75,
    line1: '一模到底', line2: '专情老工匠', short: '一模到底专情老工匠',
    pet: '#pet-yoyo', bg: '#E4F0FF', say: '顺手最重要 💙',
    rarity: 'SR · 极度专情', no: 'NO. 2026-LOYL', seal: 'LOYAL ARTISAN',
    tags: (d) => [`#${d.agents[0]?.name} ${d.agents[0]?.share}%`, '#人机默契', '#不折腾'],
    stats: [['默契值', 98], ['专注度', 95], ['心流态', 94]],
  },
  {
    id: 'early-bird',
    match: (d) => d.summary.lateHour < 2 || d.summary.lateHour >= 22,
    line1: '健康作息', line2: '准点下班王', short: '健康作息准点下班王',
    pet: '#pet-yoyo', bg: '#E2FAF1', say: '到点就关机 ☀️',
    rarity: 'SSR · 养生极客', no: 'NO. 2026-HLTH', seal: 'HEALTHY VIBER',
    tags: (d) => [`#最晚${d.summary.lateTime}`, '#高效收工', '#头发茂密'],
    stats: [['效率值', 96], ['睡眠值', 95], ['幸福感', 99]],
  },
  {
    id: 'weekend-shipper',
    match: (d) => d.summary.activeDays >= 60 && d.summary.activeDays < 180,
    line1: '周末闪电', line2: '独立造物主', short: '周末闪电独立造物主',
    pet: '#pet-click', bg: '#FFF6D6', say: '两天上线 🚀',
    rarity: 'SR+ · 闪电交付', no: 'NO. 2026-SHIP', seal: 'SOLO SHIPPER',
    tags: (d) => [`#${d.summary.activeDays}天高能`, '#独立开发', '#灵感变现'],
    stats: [['爆发力', 97], ['上线速', 95], ['脑洞值', 96]],
  },
  {
    id: 'git-artist',
    match: (d) => d.summary.sessions >= 1000,
    line1: '千轮对话', line2: '回退艺术家', short: '千轮对话回退艺术家',
    pet: '#pet-click', bg: '#E7EEFF', say: 'git reset 护体',
    rarity: 'SR+ · 稳健操盘', no: 'NO. 2026-GIT', seal: 'DIFF MASTER',
    tags: (d) => [`#${d.summary.sessions}次会话`, '#丝滑回退', '#步步为营'],
    stats: [['沟通力', 96], ['稳健度', 94], ['反悔速', 98]],
  },
  {
    id: 'vibe-pioneer',
    match: () => true,
    line1: '2026 原生', line2: 'AI 编程先驱', short: '2026 原生 AI 编程先驱',
    pet: '#pet-yoyo', bg: '#E4F0FF', say: '未来已来 ✨',
    rarity: 'SR · 时代见证者', no: 'NO. 2026-VIBE', seal: 'VIBE PIONEER',
    tags: (d) => [`#${d.user.year}年度玩家`, '#AI原生开发', '#掘金认证'],
    stats: [['前沿度', 95], ['好奇心', 96], ['成长率', 98]],
  },
];

export const MEMES_2026: MemeItem[] = [
  { id: 'terminal-loop', match: (d) => d.agents.some((a) => a.id === 'claude' || a.id === 'codex'), label: '🛫 终端风扇起飞奖', note: '2026 终端 Agent 元年：敲完回车，剩下的交给风扇和 Agent Loop。' },
  { id: 'new-lang-2026', match: (d) => d.summary.sessions >= 300, label: '🗣️ 2026 新语言大师', note: '2026 最火编程语言不再是 Python，而是「直接实现 / 继续 / 不要解释」。' },
  { id: 'context-eng', match: (d) => d.summary.tokensYi >= 30, label: '🧠 上下文饲养员', note: '从 Prompt 进化到 Context Engineering：AGENTS.md 写得好，下班走得早。' },
  { id: 'vibe-hangover', match: (d) => (d.summary.totalProjects ?? 0) >= 80, label: '🏺 Vibe 宿醉幸存者', note: '周末靠感觉狂飙 40 个功能，周一早上微笑开启代码考古模式。' },
  { id: 'mcp-hive', match: (d) => (d.summary.autoRate ?? d.summary.shareRate) >= 70, label: '🔌 MCP 免文档流', note: '2026 开发者现状：浏览器文档标签页已积灰，全靠 MCP 直连工具链。' },
  { id: 'guardrail-vip', match: (d) => d.summary.streakDays >= 21, label: '🛡️ 护栏守门员', note: '数字实习生每秒写 500 行，而你是稳住架构与安全边界的最后防线。' },
  { id: 'model-chaser', match: (d) => (d.summary.modelsTried || 0) >= 10, label: '📡 周更模型追剧党', note: '2026 大模型卷成周更番剧，你的收藏夹比追番列表还长。' },
  { id: 'token-freedom', match: (d) => d.summary.tokensYi >= 100, label: '💎 Token 自由体验卡', note: '当年省着数字符，今年 1M 上下文直接整仓塞进去。' },
  { id: 'intern-boss', match: (d) => d.summary.sessions >= 1000, label: '👔 数字实习生包工头', note: '管理一位永不睡觉、偶尔编造 API 但手速 500 行/秒的超级实习生。' },
  { id: 'night-diff', match: (d) => d.summary.lateHour >= 1 && d.summary.lateHour <= 5, label: '🌙 凌晨 Diff 猎人', note: '半夜三点和 AI 对线报错，月光见证了每一次绿灯通过。' },
  { id: 'git-shield', match: (d) => d.summary.sessions >= 200, label: '↩️ Git 回退免死金牌', note: '敢让 AI 放手重构的底气，99% 来自随时可敲的 git checkout。' },
  { id: 'no-boilerplate', match: (d) => (d.summary.autoRate ?? d.summary.shareRate) >= 50, label: '✂️ 告别样板代码奖', note: '2026 年你再也没有亲手写过一个重复的 CRUD 表单或正则。' },
  { id: 'peak-burner', match: (d) => d.summary.peakYi >= 3, label: '🌋 单日算力火山', note: '单日轰出峰值亿级消耗，那天你的终端一定热得能温咖啡。' },
  { id: 'multi-agent', match: (d) => d.agents.length >= 3, label: '🐙 多端协同忍者', note: 'IDE 补全 + CLI 闭环 + 云端 Agent 混打，工具箱从不设限。' },
  { id: 'agents-md', match: (d) => d.summary.activeDays >= 100, label: '📘 AGENTS.md 立法者', note: '2026 最高效的架构文档，是写给 AI 看的那份规则说明书。' },
  { id: 'green-ci', match: (d) => d.summary.burnDays >= 90, label: '✅ 绿灯构建守护神', note: '自己写完不算完，让 Agent 自己跑通单测才算真正收工。' },
  { id: 'weekend-lab', match: (d) => (d.summary.totalProjects ?? 0) >= 30, label: '🧪 周末灵感实验室', note: '想到一个点子？以前建个备忘录，2026 直接做出可跑 Demo。' },
  { id: 'vibe-2026', match: () => true, label: '✨ 2026 Vibe 见证官', note: '亲历从代码补全到智能体工程的范式跃迁。' },
];

export function getSlogans(pool:SloganPoolName,d:AnnualReportData) {
  const lines = defaultSlogans(pool,d).map(line=>line.replaceAll('2026',String(d.user.year)));
  return d.insights ? [d.insights[pool],...lines] : lines;
}

function defaultSlogans(pool: SloganPoolName, d: AnnualReportData): string[] {
  switch (pool) {
    case 'timeline':
      return [
        `全年追新 ${d.summary.modelsTried} 款模型，平均每两周就有「新王登基」📡`,
        `最长一款坚守 ${d.summary.longestModelDays} 天，切模型比切 Git 分支还果断 ⚡`,
        '2026 大模型卷成周更番剧，你的终端就是最强评测现场 🎬',
        '从推理链到 1M 上下文，这一年的技术浪潮你一个没落下 🌊',
        '每次新模型首发，你嘴上说再观望，手已经改完配置了 😏',
      ];
    case 'agents': {
      const a0 = d.agents[0]?.name || 'AI';
      const a1 = d.agents[1]?.name || 'Agent';
      return [
        '从副驾到主驾，今年终端风扇没停过 🛫',
        `左 ${a0} 右 ${a1}，一人就是全栈小队 ⚡`,
        '别人切窗口摸鱼，你切 Agent 搞并发 🐙',
        '2026 程序员新技能：同时给 3 个终端 Agent 派活不串台 🎛️',
        '把简单循环跑成生产力引擎，你的 CLI 比浏览器还热闹 💻',
        '不是工具太多，是每个场景都配得上最优解 🎯',
      ];
    }
    case 'heat': {
      const peakStr = splitTokenDisplay(d.summary.peakTokens).formatted;
      return [
        `连烧 ${d.summary.streakDays} 天，比 CI 流水线还敬业 🔥`,
        `全年 ${d.summary.burnDays} 天有算力输出，年底曲线直接拉满 📈`,
        '1M 上下文时代，键盘越敲越烫手 ⚡',
        `单日峰值 ${peakStr} Token，那天电脑风扇像要起飞 🌋`,
        '每一根拔地而起的蓝柱，都是灵感落地的实体证据 🧱',
        '别人晒步数排行榜，你晒 3D 算力天际线 🏙️',
      ];
    }
    case 'auto':
      if (!d.preview) {
        return [
          `${d.leadingModel} · ${d.summary.shareRate}% 的年度 Token`,
          `这一年，你用过 ${d.summary.modelsTried} 款模型`,
        ];
      }
      return d.summary.shareRate >= 75
        ? [
            '从 Prompt 到 Context，把重复交给 Agent Loop ☕️',
            '你定架构护栏，数字实习生负责狂飙 500 行/秒 🚀',
            `高达 ${d.summary.shareRate}% 自动闭环，验收才是正经事 ✨`,
            '以前逐行手敲分号，今年专心画边界、看 Diff、点合入 🛡️',
            '真正的高效不是敲得快，是让 Agent 自己把单测跑绿 ✅',
          ]
        : [
            '人机双核共舞：核心架构自己拿捏，繁琐样板交给 AI 🎹',
            `保持 ${d.summary.shareRate}% 黄金协作比，既要速度也要掌控感 ⚖️`,
            'AI 负责提速，你负责审美与边界，默契拉满 ✨',
            '每一行合入的代码，既有 AI 的效率，也有你的签名 ✍️',
          ];
    case 'night':
      return [
        `${d.summary.lateTime} 还在过单测，月光和报错一样清醒 🌙`,
        '整栋楼只剩一扇窗亮着，终端还在跑最后一轮修复 ✨',
        '数字实习生不睡觉，但你记得早点合盖 💤',
        '凌晨三点的灵感最贵，还好有 AI 陪你一起接住 ⭐',
        '全楼 15 户已熄灯，唯独你的终端还亮着绿灯 🟢',
      ];
  }
}

export function buildEquivalences(usd: number): EquivalenceItem[] {
  return [
    { ico: '🖥️', title: '旗舰显卡算力', val: `${(usd / 1999).toFixed(1)} 张`, sub: '按顶级消费卡估值' },
    { ico: '☕️', title: '续命冰美式', val: `${Math.round(usd / 5).toLocaleString('en-US')} 杯`, sub: '每天一杯能喝两年' },
    { ico: '⌨️', title: '客制化键盘', val: `${Math.max(1, Math.round(usd / 220))} 把`, sub: '够把工位摆成博物馆' },
    { ico: '🤖', title: '数字实习生', val: '24h 全勤', sub: '永不请假，手速 500 行/秒' },
  ];
}

/**
 * Self-contained real ISO QR Code (Version 3-L, 29x29, Byte mode) generator
 */
export function buildQrMatrix(text: string): number[][] {
  const bytes = Array.from(new TextEncoder().encode(text || 'https://juejin.cn/aiusage/2026'));
  const SIZE = 29;
  const DATA_CW = 55;
  const EC_CW = 15;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  bytes.forEach((b) => pushBits(b, 8));
  pushBits(0, Math.min(4, DATA_CW * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data.push(v);
  }
  const padBytes = [0xec, 0x11];
  let pi = 0;
  while (data.length < DATA_CW) data.push(padBytes[pi++ % 2]);

  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = x;
    log[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
  const gfMul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : exp[log[a] + log[b]]);

  let gen = [1];
  for (let i = 0; i < EC_CW; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], exp[i]);
    }
    gen = next;
  }
  const rem = new Array<number>(EC_CW).fill(0);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ (rem.shift() ?? 0);
    rem.push(0);
    for (let j = 0; j < EC_CW; j++) rem[j] ^= gfMul(gen[j + 1], factor);
  }
  const codewords = data.concat(rem);

  const mat = Array.from({ length: SIZE }, () => new Array<number>(SIZE).fill(0));
  const res = Array.from({ length: SIZE }, () => new Array<boolean>(SIZE).fill(false));
  const setMod = (r: number, c: number, v: boolean | number, isRes = true) => {
    if (r < 0 || c < 0 || r >= SIZE || c >= SIZE) return;
    mat[r][c] = v ? 1 : 0;
    if (isRes) res[r][c] = true;
  };
  const drawFinder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const on =
          inside &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setMod(r0 + r, c0 + c, on, true);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, SIZE - 7);
  drawFinder(SIZE - 7, 0);

  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      setMod(22 + r, 22 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1, true);
    }
  }
  for (let i = 8; i < SIZE - 8; i++) {
    setMod(6, i, i % 2 === 0, true);
    setMod(i, 6, i % 2 === 0, true);
  }
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      res[8][i] = true;
      res[i][8] = true;
    }
  }
  for (let i = SIZE - 8; i < SIZE; i++) {
    res[8][i] = true;
    res[i][8] = true;
  }
  setMod(SIZE - 8, 8, 1, true);

  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let col = SIZE - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    const up = ((SIZE - 1 - col) >> 1) % 2 === 0;
    for (let step = 0; step < SIZE; step++) {
      const r = up ? SIZE - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (res[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        if ((r + c) % 2 === 0) bit ^= 1;
        mat[r][c] = bit;
      }
    }
  }

  const fmt = 0x77c4;
  const fmtCoords1: [number, number][] = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const fmtCoords2: [number, number][] = [
    [SIZE - 1, 8], [SIZE - 2, 8], [SIZE - 3, 8], [SIZE - 4, 8], [SIZE - 5, 8], [SIZE - 6, 8], [SIZE - 7, 8],
    [8, SIZE - 8], [8, SIZE - 7], [8, SIZE - 6], [8, SIZE - 5], [8, SIZE - 4], [8, SIZE - 3], [8, SIZE - 2], [8, SIZE - 1],
  ];
  for (let i = 0; i < 15; i++) {
    const b = (fmt >> (14 - i)) & 1;
    const [r1, c1] = fmtCoords1[i];
    mat[r1][c1] = b;
    const [r2, c2] = fmtCoords2[i];
    mat[r2][c2] = b;
  }
  return mat;
}

export function formatCompactTokens(tokens: number): string {
  return Math.round(Math.max(0, tokens)).toLocaleString('zh-CN', {
    notation: 'compact',
    maximumFractionDigits: 2,
  });
}
