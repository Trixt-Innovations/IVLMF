import { cachePassportDetail } from '@/lib/tablet-db';
import type {
  BackfillPredictionResponse,
  BenchTestPayload,
  HealthResponse,
  InferenceResultOut,
  PassportCreatePayload,
  PassportDetailResponse,
  SyncAckRequest,
  SyncAckResponse,
  SyncExportBundle,
  SyncImportRequest,
  SyncPreviewResponse,
  SyncStatusResponse,
  ValveListItem,
  VisitPredictionResponse,
} from '@/lib/types';

export interface NetworkEndpointsConfig {
  jetsonBaseUrl: string;
  cloudSyncUrl: string;
  mockCloudMode: boolean;
  tabletDeviceName: string;
}

const STORAGE_KEY = 'ivlmf_network_endpoints_v1';

function resolveDefaultJetsonUrl(): string {
  if (import.meta.env.VITE_JETSON_API_URL) {
    return import.meta.env.VITE_JETSON_API_URL;
  }
  if (
    typeof window !== 'undefined' &&
    window.location.hostname !== 'localhost' &&
    window.location.hostname !== '127.0.0.1'
  ) {
    return window.location.origin;
  }
  return 'http://localhost:8000';
}

const DEFAULT_CONFIG: NetworkEndpointsConfig = {
  jetsonBaseUrl: resolveDefaultJetsonUrl(),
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

export async function fetchValves(
  query?: string,
  limit = 50,
  offset = 0,
): Promise<ValveListItem[]> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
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

export async function fetchSyncPreview(
  limit = 5,
  offset = 0,
): Promise<SyncPreviewResponse> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  return jetsonFetch<SyncPreviewResponse>(`/api/sync/preview?${params.toString()}`);
}

export async function exportDeltaFromJetson(): Promise<SyncExportBundle> {
  return jetsonFetch<SyncExportBundle>('/api/sync/export', { timeoutMs: 12000 });
}

export async function sendSyncAckToJetson(payload: SyncAckRequest): Promise<SyncAckResponse> {
  return jetsonFetch<SyncAckResponse>('/api/sync/ack', {
    method: 'POST',
    body: JSON.stringify(payload),
    timeoutMs: 45000,
  });
}

export async function sendCloudImportToJetson(payload: SyncImportRequest): Promise<void> {
  await jetsonFetch('/api/sync/import', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function createPassportOnJetson(
  payload: PassportCreatePayload,
): Promise<PassportDetailResponse> {
  const detail = await jetsonFetch<PassportDetailResponse>('/api/passports', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  await cachePassportDetail(detail);
  return detail;
}

export async function submitBenchTestOnJetson(
  identifier: string,
  payload: BenchTestPayload,
): Promise<VisitPredictionResponse> {
  return jetsonFetch<VisitPredictionResponse>(
    `/api/passports/${encodeURIComponent(identifier)}/tests`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 10000,
    },
  );
}

export async function backfillHistoryOnJetson(
  identifier: string,
  records: BenchTestPayload[],
  dataOrigin: 'REAL' | 'MANUAL' | 'SIMULATED' = 'MANUAL',
): Promise<BackfillPredictionResponse> {
  return jetsonFetch<BackfillPredictionResponse>(
    `/api/passports/${encodeURIComponent(identifier)}/backfill`,
    {
      method: 'POST',
      body: JSON.stringify({ records, data_origin: dataOrigin }),
      timeoutMs: 15000,
    },
  );
}

export async function previewStatelessInference(
  payload: BenchTestPayload & {
    set_pressure: number;
    valve_size?: string | null;
    manufacturer?: string | null;
    visit_number?: number;
  },
): Promise<InferenceResultOut> {
  return jetsonFetch<InferenceResultOut>('/api/predict/preview', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateRecommendationDecisionOnJetson(
  recommendationId: string,
  decisionStatus: 'APPROVED' | 'REJECTED' | 'DEFERRED',
  decisionComments?: string | null,
): Promise<void> {
  await jetsonFetch(`/api/recommendations/${encodeURIComponent(recommendationId)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      decision_status: decisionStatus,
      decision_comments: decisionComments?.trim() || null,
    }),
  });
}

export interface CloudSyncReceipt {
  cloud_reference: string;
  cloud_delta?: Record<string, Array<Record<string, unknown>>>;
}

export async function syncBundleWithCloud(
  bundle: SyncExportBundle,
): Promise<CloudSyncReceipt> {
  const { cloudSyncUrl, mockCloudMode, tabletDeviceName } = getNetworkConfig();

  if (mockCloudMode) {
    // Simulated cloud receipt for offline / pre-cloud testing
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    const shortId = bundle.sync_id.slice(0, 8);
    const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    return {
      cloud_reference: `sim-cloud-${stamp}-${shortId}`,
    };
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(cloudSyncUrl, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bundle,
        tablet_device_name: tabletDeviceName,
      }),
    });
    if (!response.ok) {
      throw new Error(`Cloud HTTP ${response.status}`);
    }
    const data = (await response.json()) as Partial<CloudSyncReceipt>;
    return {
      cloud_reference: data.cloud_reference || `cloud-${bundle.sync_id.slice(0, 8)}`,
      cloud_delta: data.cloud_delta,
    };
  } finally {
    window.clearTimeout(timeout);
  }
}
