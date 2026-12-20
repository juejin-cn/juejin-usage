import type { statsSchema } from './annual-schema.js';
import type { z } from 'zod';

type AnnualStats = z.infer<ReturnType<typeof statsSchema>>;

export function buildAnnualReferences(stats: AnnualStats) {
  const titles: string[] = ['AI 编程年度玩家'];
  const keywords: string[] = ['AI 编程', '年度用量', 'Token'];
  const memes: { phrase: string; evidence: string }[] = [];

  if (stats.tools.some(({ name, tokens }) => tokens > 0 && /^(codex|claude(?:[ -]code)?)$/i.test(name))) {
    titles.unshift('终端指挥官', '命令行常驻嘉宾');
    keywords.unshift('终端搭档', '命令行协作');
    memes.push({ phrase: '终端风扇起飞', evidence: '统计包含 Codex 或 Claude Code 用量' });
  }

  const toolCount = stats.tools.filter(({ tokens }) => tokens > 0).length;
  if (toolCount >= 4) {
    titles.unshift('多端 Agent 蜂群调度长', 'Agent 工具箱管理员');
    keywords.unshift('多端协同');
    memes.push({ phrase: '蜂群出动', evidence: `使用过 ${toolCount} 款工具` });
  }

  if (stats.modelCount >= 10) {
    titles.unshift('模型探索雷达站', '模型试吃鉴赏家');
    keywords.unshift('模型追剧党');
    const evidence = `使用过 ${stats.modelCount} 款模型`;
    memes.push({ phrase: '周更模型追剧党', evidence }, { phrase: '模型界海王', evidence });
  }

  if (stats.streak >= 21) {
    titles.unshift('上下文续航员', '上下文耐力选手');
    keywords.unshift('连续打卡');
    const evidence = `最长连续活跃 ${stats.streak} 天`;
    memes.push({ phrase: '上下文续航', evidence }, { phrase: '防失忆护工', evidence });
  }

  if (stats.tokens >= 10_000_000_000) {
    titles.unshift('亿级算力终端包工头');
    keywords.unshift('亿级算力');
    memes.push({ phrase: 'Token 自由体验卡', evidence: '年度用量达到百亿 Token' });
  }

  if (stats.sessions >= 1000) {
    titles.unshift('千轮对话接力员', '赛博话匣子');
    keywords.unshift('千轮对话');
    memes.push({ phrase: '千轮对话接力', evidence: `按小时桶累计 ${stats.sessions} 次会话` });
  }

  if (stats.latest && Number(stats.latest.time.slice(0, 2)) < 6) {
    titles.unshift('凌晨代码守夜人');
    keywords.unshift('凌晨收工');
    memes.push({ phrase: '凌晨 Diff 猎人', evidence: `有一条凌晨 ${stats.latest.time} 的最晚使用记录` });
  }

  if (stats.activeDays >= 100) {
    titles.unshift('百日代码打卡人', '键盘长跑选手', 'Tab 键焊死艺术家');
    keywords.unshift('百日活跃');
    const evidence = `全年活跃 ${stats.activeDays} 天`;
    memes.push({ phrase: '年度打卡章盖满', evidence }, { phrase: '赛博全勤奖', evidence });
  }

  const activeMonths = stats.months.filter(({ tokens }) => tokens > 0);
  if (activeMonths.length === 12) {
    titles.unshift('十二个月编程打卡人');
    keywords.unshift('月月在线');
    memes.push({ phrase: '全年日历无空月', evidence: '12 个月均有 Token 用量' });
  }

  if (stats.peak && stats.peak.tokens >= 300_000_000) {
    titles.unshift('单日算力火山');
    keywords.unshift('峰值爆发');
    memes.push({ phrase: '单日算力火山', evidence: `${stats.peak.name} 用量至少 3 亿 Token` });
  }

  const topModelTokens = Math.max(0, ...stats.models.map(({ tokens }) => tokens));
  if (stats.tokens > 0 && topModelTokens / stats.tokens >= 0.75) {
    titles.unshift('一模到底老工匠', '本命模型守望者');
    keywords.unshift('本命模型');
    memes.push({ phrase: '一模到底', evidence: '第一名模型占年度 Token 用量至少 75%' });
  }

  const monthlyLeaders = new Set(
    activeMonths.flatMap(({ model }) => model ? [model] : []),
  );
  if (monthlyLeaders.size >= 3) {
    titles.unshift('模型换挡驾驶员', '模型轮值安排师');
    keywords.unshift('模型换挡');
    const evidence = `月度主力共涉及 ${monthlyLeaders.size} 款模型`;
    memes.push({ phrase: '月度模型接力赛', evidence }, { phrase: '端水大师', evidence });
  }

  const mostUsedToolTokens = Math.max(0, ...stats.tools.map(({ tokens }) => tokens));
  if (stats.tokens > 0 && mostUsedToolTokens / stats.tokens >= 0.75) {
    titles.unshift('常驻 Agent 搭档');
    keywords.unshift('主力搭档');
    memes.push({ phrase: '本命搭子常驻', evidence: '第一名工具占年度 Token 用量至少 75%' });
  }

  if (stats.latest && Number(stats.latest.time.slice(0, 2)) >= 22) {
    titles.unshift('深夜终端值班员');
    keywords.unshift('夜间收工');
    memes.push({ phrase: '终端晚班打卡', evidence: `最晚使用记录为 ${stats.latest.time}` });
  }

  if (stats.longestModelDays >= 30) {
    titles.unshift('长线模型搭档');
    keywords.unshift('长线搭档');
    memes.push({ phrase: '模型长约已续签', evidence: `单模型最长使用记录为 ${stats.longestModelDays} 天` });
  }

  return { titles, keywords, memes };
}
