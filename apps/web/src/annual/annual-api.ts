import { getApiBearer, isCliBackend, setApiBearer } from '@/lib/api';
import { fetchJuejinUserProfile } from '@/lib/juejin-client-link';
import type { AnnualReportApi } from './catalog';
import { reportSchema } from './annual-schema';

export type AnnualFetchResult =
  | { kind: 'ok'; report: AnnualReportApi; userName: string; source: 'annual-api' }
  | { kind: 'unauthenticated' }
  | { kind: 'empty' }
  | { kind: 'error'; message: string };

function annualEndpointUrl(year: number): string {
  if (isCliBackend()) return `/functions/tud-annual/${year}`;
  const base = (import.meta.env.VITE_API_BASE ?? '').trim().replace(/\/$/, '');
  return base ? `${base}/functions/tud-annual/${year}` : `/api/functions/tud-annual/${year}`;
}

export async function fetchAnnualReport(year: number, signal?: AbortSignal): Promise<AnnualFetchResult> {
  let userId: string | null = null;
  let userName = '掘友';

  if (!isCliBackend()) {
    try {
      const profile = await fetchJuejinUserProfile();
      if (signal?.aborted) return { kind: 'error', message: 'aborted' };
      if (profile) {
        userId = profile.userId;
        userName = profile.userName || '掘友';
        if (getApiBearer() !== profile.userId) {
          setApiBearer(profile.userId);
        }
      }
    } catch {
      // Fall through to stored bearer check
    }

    if (!userId) {
      userId = getApiBearer();
    }
    if (!userId) {
      return { kind: 'unauthenticated' };
    }
  }

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (userId) headers['x-user-id'] = userId;
    const res = await fetch(annualEndpointUrl(year), { headers, signal });
    if (res.status === 401 || res.status === 403) return { kind: 'unauthenticated' };
    if (!res.ok) throw new Error();
    const body = await res.json();
    if (!body.success) throw new Error();
    if (body.data === null) return { kind: 'empty' };
    const { stats, insights } = reportSchema(year).parse(body.data);
    return { kind: 'ok', report: { ...stats, year, insights }, userName, source: 'annual-api' };
  } catch {
    return { kind: 'error', message: '年报读取失败，请稍后重试' };
  }
}
