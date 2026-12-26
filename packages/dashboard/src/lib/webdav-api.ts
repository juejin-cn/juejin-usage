export interface WebDavRemoteDeviceSummary {
  deviceId: string;
  deviceName: string;
  hostname: string;
  updatedAt: string | null;
  monthCount: number;
  totalRows: number;
}

export interface WebDavConfigView {
  enabled: boolean;
  url: string;
  remotePath: string;
  username: string;
  hasPassword: boolean;
  autoSync: boolean;
  intervalMinutes: number;
  deviceId: string;
  deviceName: string;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  remoteDevices: WebDavRemoteDeviceSummary[];
}

export interface WebDavConfigUpdate {
  enabled?: boolean;
  url?: string;
  remotePath?: string;
  username?: string;
  password?: string;
  clearPassword?: boolean;
  autoSync?: boolean;
  intervalMinutes?: number;
  deviceName?: string;
}

export interface WebDavTestResult {
  ok: boolean;
  status?: number;
  message: string;
  directoryExists?: boolean;
}

export interface WebDavSyncResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  pushedMonths: string[];
  pulledMonths: Array<{ deviceId: string; month: string }>;
  remoteDevices: WebDavRemoteDeviceSummary[];
  remoteChanged: boolean;
  syncedAt: string;
  error?: string;
}

interface Envelope<T> {
  success: boolean;
  message: string;
  data: T | null;
}

async function requestWebDav<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  let body: Envelope<T> | null = null;
  try {
    body = (await res.json()) as Envelope<T>;
  } catch {
    throw new Error(`${init?.method ?? 'GET'} ${path} → HTTP ${res.status}`);
  }
  if (!res.ok || !body || body.success !== true || body.data === null) {
    const detail =
      body?.data && typeof body.data === 'object' && 'detail' in body.data
        ? String((body.data as { detail?: unknown }).detail ?? '').trim()
        : '';
    throw new Error(detail || body?.message || `HTTP ${res.status}`);
  }
  return body.data;
}

export async function fetchWebDavConfig(): Promise<WebDavConfigView> {
  return requestWebDav<WebDavConfigView>('/functions/tud-webdav-config');
}

export async function saveWebDavConfig(
  update: WebDavConfigUpdate,
): Promise<WebDavConfigView> {
  return requestWebDav<WebDavConfigView>('/functions/tud-webdav-config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(update),
  });
}

export async function testWebDavConfig(
  draft?: WebDavConfigUpdate,
): Promise<WebDavTestResult> {
  return requestWebDav<WebDavTestResult>('/functions/tud-webdav-test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(draft ?? {}),
  });
}

export async function triggerWebDavSync(
  force = true,
): Promise<WebDavSyncResult> {
  return requestWebDav<WebDavSyncResult>('/functions/tud-webdav-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force }),
  });
}
