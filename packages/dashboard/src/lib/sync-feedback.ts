interface SyncFeedbackInput {
  ok: boolean;
  results?: unknown[];
  cloudUpload?: { status: 'uploaded' | 'pending' | 'skipped' | 'failed' | 'unknown' };
}

/** Local success cannot promise that the cloud query has caught up. */
export function syncFeedback(result: SyncFeedbackInput): {
  title: string;
  description?: string;
  variant: 'success' | 'warning' | 'danger' | 'default';
} {
  if (!result.ok) return { title: '同步失败，请稍后重试', variant: 'danger' };
  // Only display explicit collector warnings. Other skips include tools that
  // are not installed and routine polling limits. Never render raw errors.
  for (const item of result.results ?? []) {
    if (!item || typeof item !== 'object' || !('source' in item) || item.source !== 'trae' ||
        !('traeCnIssue' in item)) continue;
    const issue = item.traeCnIssue;
    if (issue !== 'missing-key' && issue !== 'read-failed') continue;
    const status = result.cloudUpload?.status;
    return {
      title: issue === 'missing-key'
        ? 'Trae CN 缺少数据库密钥，未采集本次用量'
        : 'Trae CN 用量读取失败，请检查本地数据库',
      description: status === 'failed' ? '云端上报失败，将自动重试'
        : status === 'pending' ? '云端仍有数据待补报'
        : status === 'skipped' ? '本次未上报云端' : undefined,
      variant: 'warning',
    };
  }
  switch (result.cloudUpload?.status) {
    case 'uploaded': return { title: '本地同步完成，云端上报已完成', variant: 'success' };
    case 'pending': return { title: '本地同步完成，云端仍有数据待补报', variant: 'warning' };
    case 'failed': return { title: '本地同步完成，云端上报失败，将自动重试', variant: 'warning' };
    case 'skipped': return { title: '本地同步完成，未上报云端，请检查账号关联与同步设置', variant: 'default' };
    default: return { title: '本地同步完成，云端上报状态未确认', variant: 'default' };
  }
}
