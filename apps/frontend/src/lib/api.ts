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
  useCustomJetsonUrl: boolean;
  jetsonBaseUrl: string;
  cloudSyncUrl: string;
  mockCloudMode: boolean;
  tabletDeviceName: string;
}

const STORAGE_KEY = 'ivlmf_network_endpoints_v1';
const DEFAULT_CLOUD_SYNC_URL =
  import.meta.env.VITE_CLOUD_SYNC_URL || 'https://cloud.ivlmf.example/api/sync';

function isLocalDevHost(): boolean {
  if (typeof window === 'undefined') return true;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function resolveDefaultJetsonUrl(): string {
  if (import.meta.env.VITE_JETSON_API_URL) {
    return import.meta.env.VITE_JETSON_API_URL.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && !isLocalDevHost()) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return 'http://localhost:8000';
}

function getDefaultConfig(): NetworkEndpointsConfig {
  return {
    useCustomJetsonUrl: false,
    jetsonBaseUrl: resolveDefaultJetsonUrl(),
    cloudSyncUrl: DEFAULT_CLOUD_SYNC_URL,
    mockCloudMode: true,
    tabletDeviceName: 'IVLMF-Workshop-Tablet-01',
  };
}

function sanitizeCloudUrl(raw?: string): string {
  const cleaned = (raw || DEFAULT_CLOUD_SYNC_URL).trim().replace(/\/+$/, '');
  if (/trixt-ivlmf/i.test(cleaned)) {
    return DEFAULT_CLOUD_SYNC_URL;
  }
  return cleaned || DEFAULT_CLOUD_SYNC_URL;
}

const configListeners = new Set<() => void>();

export function getNetworkConfig(): NetworkEndpointsConfig {
  const defaults = getDefaultConfig();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<NetworkEndpointsConfig>;

    const cloudSyncUrl = sanitizeCloudUrl(parsed.cloudSyncUrl);
    const savedJetsonUrl = (parsed.jetsonBaseUrl || '').trim().replace(/\/+$/, '');

    // Determine whether to use a custom Jetson URL or auto same-origin.
    // On a non-localhost host (e.g. https://10.42.0.1 on the Jetson hotspot),
    // legacy configs without `useCustomJetsonUrl` and mixed-content http:// or localhost URLs
    // automatically heal back to same-origin so Caddy's /api/* proxy works reliably.
    let useCustomJetsonUrl = parsed.useCustomJetsonUrl ?? false;
    if (typeof window !== 'undefined' && !isLocalDevHost()) {
      const isHttpsPage = window.location.protocol === 'https:';
      const isUnsafeMixedOrLocal =
        !savedJetsonUrl ||
        /^http:\/\/(localhost|127\.0\.0\.1)/i.test(savedJetsonUrl) ||
        (isHttpsPage && /^http:\/\//i.test(savedJetsonUrl));
      if (isUnsafeMixedOrLocal) {
        useCustomJetsonUrl = false;
      }
    } else if (parsed.useCustomJetsonUrl === undefined && savedJetsonUrl && savedJetsonUrl !== defaults.jetsonBaseUrl) {
      useCustomJetsonUrl = true;
    }

    const effectiveJetsonUrl =
      useCustomJetsonUrl && savedJetsonUrl ? savedJetsonUrl : defaults.jetsonBaseUrl;

    const normalized: NetworkEndpointsConfig = {
      useCustomJetsonUrl,
      jetsonBaseUrl: effectiveJetsonUrl,
      cloudSyncUrl,
      mockCloudMode: parsed.mockCloudMode ?? defaults.mockCloudMode,
      tabletDeviceName: (parsed.tabletDeviceName || defaults.tabletDeviceName).trim(),
    };

    // Persist automatic migrations (e.g. legacy trixt URL or healed mixed-content URL)
    if (
      parsed.cloudSyncUrl !== normalized.cloudSyncUrl ||
      parsed.useCustomJetsonUrl !== normalized.useCustomJetsonUrl ||
      parsed.jetsonBaseUrl !== normalized.jetsonBaseUrl
    ) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
      } catch {
        // ignore storage quota/privacy errors
      }
    }

    return normalized;
  } catch {
    return defaults;
  }
}

export function saveNetworkConfig(next: Partial<NetworkEndpointsConfig>): NetworkEndpointsConfig {
  const current = getNetworkConfig();
  const useCustomJetsonUrl = next.useCustomJetsonUrl ?? current.useCustomJetsonUrl;
  const rawJetsonUrl = (next.jetsonBaseUrl ?? current.jetsonBaseUrl).trim().replace(/\/+$/, '');
  const merged: NetworkEndpointsConfig = {
    useCustomJetsonUrl,
    jetsonBaseUrl: useCustomJetsonUrl && rawJetsonUrl ? rawJetsonUrl : resolveDefaultJetsonUrl(),
    cloudSyncUrl: sanitizeCloudUrl(next.cloudSyncUrl ?? current.cloudSyncUrl),
    mockCloudMode: next.mockCloudMode ?? current.mockCloudMode,
    tabletDeviceName: (next.tabletDeviceName ?? current.tabletDeviceName).trim() || 'IVLMF-Workshop-Tablet-01',
  };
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
  const timeoutMs = init?.timeoutMs ?? 6000;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  const url = `${jetsonBaseUrl}${path}`;

  const headers: Record<string, string> = {};
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (init?.headers) {
    Object.assign(headers, init.headers);
  }

  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers,
    });
    if (!response.ok) {
      if (response.status === 502 || response.status === 503 || response.status === 504) {
        throw new Error(
          `Jetson web proxy returned HTTP ${response.status} — the backend service on port 8000 is not responding.`,
        );
      }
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
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(
        `Timed out reaching ${jetsonBaseUrl} after ${(timeoutMs / 1000).toFixed(1)}s.`,
      );
    }
    if (err instanceof TypeError) {
      const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
      if (isHttpsPage && /^http:\/\//i.test(jetsonBaseUrl)) {
        throw new Error(
          `Blocked by HTTPS Mixed Content: cannot connect from HTTPS to ${jetsonBaseUrl}.`,
        );
      }
      throw new Error(
        `Cannot reach ${jetsonBaseUrl} — check IVLMF-Workshop Wi-Fi and HTTPS certificate trust.`,
      );
    }
    throw err;
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function fetchJetsonHealth(): Promise<HealthResponse> {
  return jetsonFetch<HealthResponse>('/api/health', { timeoutMs: 5500 });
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
