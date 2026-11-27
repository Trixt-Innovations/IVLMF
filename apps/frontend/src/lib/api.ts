import { cachePassportDetail } from '@/lib/tablet-db';
import type {
  HealthResponse,
  PassportDetailResponse,
  SyncAckRequest,
  SyncExportBundle,
  SyncImportRequest,
  SyncStatusResponse,
  ValveListItem,
} from '@/lib/types';

export interface NetworkEndpointsConfig {
  jetsonBaseUrl: string;
  cloudSyncUrl: string;
  mockCloudMode: boolean;
  tabletDeviceName: string;
}

const STORAGE_KEY = 'ivlmf_network_endpoints_v1';

const DEFAULT_CONFIG: NetworkEndpointsConfig = {
  jetsonBaseUrl: import.meta.env.VITE_JETSON_API_URL || 'http://localhost:8000',
  cloudSyncUrl: import.meta.env.VITE_CLOUD_SYNC_URL || 'https://cloud.trixt-ivlmf.example/api/sync',
  mockCloudMode: true,
  tabletDeviceName: 'IVLMF-Workshop-Tablet-01',
};

const configListeners = new Set<() => void>();

export function getNetworkConfig(): NetworkEndpointsConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_CONFIG;
    const parsed = JSON.parse(raw) as Partial<NetworkEndpointsConfig>;
    return {
      jetsonBaseUrl: (parsed.jetsonBaseUrl || DEFAULT_CONFIG.jetsonBaseUrl).replace(/\/+$/, ''),
      cloudSyncUrl: (parsed.cloudSyncUrl || DEFAULT_CONFIG.cloudSyncUrl).replace(/\/+$/, ''),
      mockCloudMode: parsed.mockCloudMode ?? DEFAULT_CONFIG.mockCloudMode,
      tabletDeviceName: parsed.tabletDeviceName || DEFAULT_CONFIG.tabletDeviceName,
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

export function saveNetworkConfig(next: Partial<NetworkEndpointsConfig>): NetworkEndpointsConfig {
  const merged: NetworkEndpointsConfig = {
    ...getNetworkConfig(),
    ...next,
  };
  merged.jetsonBaseUrl = merged.jetsonBaseUrl.trim().replace(/\/+$/, '');
  merged.cloudSyncUrl = merged.cloudSyncUrl.trim().replace(/\/+$/, '');
  localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  for (const fn of configListeners) fn();
  return merged;
}

export function subscribeNetworkConfig(listener: () => void): () => void {
  configListeners.add(listener);
  return () => {
    configListeners.delete(listener);
  };
}

async function jetsonFetch<T>(
  path: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<T> {
  const { jetsonBaseUrl } = getNetworkConfig();
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), init?.timeoutMs ?? 6000);

  try {
    const response = await fetch(`${jetsonBaseUrl}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const errBody = (await response.json()) as { detail?: string };
        if (errBody.detail) detail = errBody.detail;
      } catch {
        // ignore JSON parse failure on non-JSON error
      }
      throw new Error(detail);
    }
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function fetchJetsonHealth(): Promise<HealthResponse> {
  return jetsonFetch<HealthResponse>('/api/health', { timeoutMs: 3500 });
}

export async function fetchValves(query?: string, limit = 50): Promise<ValveListItem[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (query?.trim()) params.set('q', query.trim());
  return jetsonFetch<ValveListItem[]>(`/api/valves?${params.toString()}`);
}

export async function lookupPassportOnJetson(code: string): Promise<PassportDetailResponse> {
  const params = new URLSearchParams({ code: code.trim() });
  const detail = await jetsonFetch<PassportDetailResponse>(
    `/api/passports/lookup?${params.toString()}`,
  );
  await cachePassportDetail(detail);
  return detail;
}

export async function fetchSyncStatus(): Promise<SyncStatusResponse> {
  return jetsonFetch<SyncStatusResponse>('/api/sync/status');
}

export async function exportDeltaFromJetson(): Promise<SyncExportBundle> {
  return jetsonFetch<SyncExportBundle>('/api/sync/export', { timeoutMs: 12000 });
}

export async function sendSyncAckToJetson(payload: SyncAckRequest): Promise<void> {
  await jetsonFetch('/api/sync/ack', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function sendCloudImportToJetson(payload: SyncImportRequest): Promise<void> {
  await jetsonFetch('/api/sync/import', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
