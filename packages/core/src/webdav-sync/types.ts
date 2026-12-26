export interface WebDavConfig {
  enabled: boolean;
  /** WebDAV endpoint root URL, e.g. https://dav.jianguoyun.com/dav/ */
  url: string;
  /** Subfolder under endpoint root (default: "tally-usage"). */
  remotePath: string;
  username: string;
  /** Stored locally in config.json; never returned raw to the dashboard UI. */
  password: string;
  /** Automatically sync after local usage sync rounds (throttled by intervalMinutes). */
  autoSync: boolean;
  /** Minimum interval in minutes between background WebDAV syncs (1..1440). */
  intervalMinutes: number;
  /** Friendly device display name (defaults to OS hostname). */
  deviceName?: string;
  lastSyncAt?: string | null;
  lastSyncError?: string | null;
  lastSyncedDevices?: number;
}

export interface WebDavRemoteMonthMeta {
  sha256: string;
  rows: number;
  bytes: number;
  updatedAt: string;
}

export interface WebDavRemoteDeviceMeta {
  schemaVersion: 1;
  deviceId: string;
  deviceName: string;
  hostname: string;
  updatedAt: string;
  months: Record<string, WebDavRemoteMonthMeta>;
}

export interface WebDavRemoteDeviceSummary {
  deviceId: string;
  deviceName: string;
  hostname: string;
  updatedAt: string | null;
  monthCount: number;
  totalRows: number;
}

export interface WebDavSyncState {
  schemaVersion: 1;
  lastSyncAt: string | null;
  lastError: string | null;
  pushedHashes: Record<string, string>;
  metaPushedHash?: string | null;
  pulledHashes: Record<string, Record<string, string>>;
  remoteDevices: Record<string, WebDavRemoteDeviceSummary>;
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
