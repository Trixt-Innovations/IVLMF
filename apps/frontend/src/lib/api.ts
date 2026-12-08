import { cachePassportDetail } from '@/lib/tablet-db';
import type {
  BackfillPredictionResponse,
  BenchTestPayload,
  CloudPullCandidateValve,
  CloudPullResponse,
  HealthResponse,
  InferenceResultOut,
  PassportCreatePayload,
  PassportDetailResponse,
  SyncAckRequest,
  SyncAckResponse,
  SyncExportBundle,
  SyncImportRequest,
  SyncImportResponse,
  SyncPreviewResponse,
  SyncStatusResponse,
  ValveIdRemapping,
  ValveListItem,
  VisitPredictionResponse,
} from '@/lib/types';

export interface NetworkEndpointsConfig {
  useCustomJetsonUrl: boolean;
  jetsonBaseUrl: string;
  cloudSyncUrl: string;
  tabletDeviceName: string;
}

const STORAGE_KEY = 'ivlmf_network_endpoints_v1';
const DEFAULT_CLOUD_SYNC_URL =
  import.meta.env.VITE_CLOUD_SYNC_URL || 'https://cloud.ivlmf.example/api/sync';

function isLocalhostUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url.trim());
}

export function resolveDefaultJetsonUrl(): string {
  const envUrl = (import.meta.env.VITE_JETSON_API_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && !isLocalhostUrl(envUrl)) {
    return envUrl;
  }
  return '';
}

function getDefaultConfig(): NetworkEndpointsConfig {
  return {
    useCustomJetsonUrl: false,
    jetsonBaseUrl: resolveDefaultJetsonUrl(),
    cloudSyncUrl: DEFAULT_CLOUD_SYNC_URL,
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

    // Always purge legacy localhost / mixed-content overrides so the PWA stays
    // cleanly same-origin (Caddy on Jetson / Vite proxy in dev) unless explicitly pointed at a remote Jetson IP.
    let useCustomJetsonUrl = Boolean(parsed.useCustomJetsonUrl && savedJetsonUrl);
    const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
    if (
      !savedJetsonUrl ||
      isLocalhostUrl(savedJetsonUrl) ||
      (isHttpsPage && /^http:\/\//i.test(savedJetsonUrl))
    ) {
      useCustomJetsonUrl = false;
    }

    const effectiveJetsonUrl =
      useCustomJetsonUrl && savedJetsonUrl ? savedJetsonUrl : defaults.jetsonBaseUrl;

    const normalized: NetworkEndpointsConfig = {
      useCustomJetsonUrl,
      jetsonBaseUrl: effectiveJetsonUrl,
      cloudSyncUrl,
      tabletDeviceName: (parsed.tabletDeviceName || defaults.tabletDeviceName).trim(),
    };

    if (
      'mockCloudMode' in parsed ||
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
  const rawJetsonUrl = (next.jetsonBaseUrl ?? current.jetsonBaseUrl).trim().replace(/\/+$/, '');
  const sanitizedJetsonUrl = rawJetsonUrl && !isLocalhostUrl(rawJetsonUrl) ? rawJetsonUrl : '';
  const useCustomJetsonUrl =
    next.useCustomJetsonUrl !== undefined
      ? Boolean(next.useCustomJetsonUrl && sanitizedJetsonUrl)
      : Boolean(sanitizedJetsonUrl);
  const merged: NetworkEndpointsConfig = {
    useCustomJetsonUrl,
    jetsonBaseUrl: useCustomJetsonUrl ? sanitizedJetsonUrl : resolveDefaultJetsonUrl(),
    cloudSyncUrl: sanitizeCloudUrl(next.cloudSyncUrl ?? current.cloudSyncUrl),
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
  const targetLabel = jetsonBaseUrl || 'Jetson host';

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
        throw new Error(`Jetson backend unavailable (HTTP ${response.status}).`);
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
        `Timed out reaching ${targetLabel} (${(timeoutMs / 1000).toFixed(1)}s).`,
      );
    }
    if (err instanceof TypeError) {
      const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
      if (isHttpsPage && /^http:\/\//i.test(jetsonBaseUrl)) {
        throw new Error(`HTTPS page cannot connect to HTTP host (${jetsonBaseUrl}).`);
      }
      throw new Error(`Cannot reach ${targetLabel} — check IVLMF-Workshop Wi-Fi.`);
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

export async function sendCloudImportToJetson(
  payload: SyncImportRequest,
): Promise<SyncImportResponse> {
  return jetsonFetch<SyncImportResponse>('/api/sync/import', {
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

const CLOUD_PULL_HEAD_KEY = 'ivlmf_cloud_pull_head_v1';

function getLastCloudPullHead(cloudSyncUrl: string): string | null {
  try {
    const raw = localStorage.getItem(CLOUD_PULL_HEAD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed[cloudSyncUrl] || null;
  } catch {
    return null;
  }
}

function saveLastCloudPullHead(cloudSyncUrl: string, timestamp: string): void {
  try {
    const raw = localStorage.getItem(CLOUD_PULL_HEAD_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    parsed[cloudSyncUrl] = timestamp;
    localStorage.setItem(CLOUD_PULL_HEAD_KEY, JSON.stringify(parsed));
  } catch {
    // ignore storage errors
  }
}

function mergeDeltaPayloads(
  first?: Record<string, Array<Record<string, unknown>>>,
  second?: Record<string, Array<Record<string, unknown>>>,
): Record<string, Array<Record<string, unknown>>> | undefined {
  if (!first && !second) return undefined;
  const idFieldByKey: Record<string, string> = {
    valves: 'valve_id',
    passports: 'passport_id',
    visits: 'visit_id',
    test_records: 'test_id',
  };
  const merged: Record<string, Array<Record<string, unknown>>> = {};
  const keys = new Set([...Object.keys(first || {}), ...Object.keys(second || {})]);
  let total = 0;

  for (const key of keys) {
    const idField = idFieldByKey[key];
    const combined = [...(first?.[key] || []), ...(second?.[key] || [])];
    if (!idField) {
      merged[key] = combined;
      total += combined.length;
      continue;
    }
    const dedup = new Map<string, Record<string, unknown>>();
    for (const row of combined) {
      const id = String(row[idField] ?? '');
      if (id) {
        dedup.set(id, row);
      }
    }
    const rows = Array.from(dedup.values());
    merged[key] = rows;
    total += rows.length;
  }

  return total > 0 ? merged : undefined;
}

export function rebaseBundleWithRemappings(
  bundle: SyncExportBundle,
  remappings: ValveIdRemapping[],
): SyncExportBundle {
  if (remappings.length === 0) return bundle;
  const byValveId = new Map(remappings.map((r) => [r.valve_id, r]));

  const nextValves = (bundle.payload.valves || []).map((v) => {
    const remap = byValveId.get(String(v.valve_id ?? ''));
    if (!remap) return v;
    return {
      ...v,
      valve_tag: remap.new_valve_tag,
    };
  });

  const nextPassports = (bundle.payload.passports || []).map((p) => {
    const remap = byValveId.get(String(p.valve_id ?? ''));
    if (!remap) return p;
    return {
      ...p,
      passport_number: remap.new_passport_number,
      qr_code_value: remap.new_qr_code_value,
    };
  });

  return {
    ...bundle,
    payload: {
      ...bundle.payload,
      valves: nextValves,
      passports: nextPassports,
    },
  };
}

function extractCandidateValves(bundle: SyncExportBundle): CloudPullCandidateValve[] {
  const passportsByValve = new Map<string, string>();
  for (const p of bundle.payload.passports || []) {
    const vId = String(p.valve_id ?? '');
    const ppNum = typeof p.passport_number === 'string' ? p.passport_number : '';
    if (vId && ppNum) passportsByValve.set(vId, ppNum);
  }

  const candidates: CloudPullCandidateValve[] = [];
  for (const v of bundle.payload.valves || []) {
    const valve_id = String(v.valve_id ?? '').trim();
    const valve_tag = String(v.valve_tag ?? '').trim();
    if (!valve_id || !valve_tag) continue;
    candidates.push({
      valve_id,
      valve_tag,
      passport_number: passportsByValve.get(valve_id) ?? null,
      serial_number: typeof v.serial_number === 'string' ? v.serial_number : null,
    });
  }
  return candidates;
}

export async function pullCloudState(
  candidateValves: CloudPullCandidateValve[] = [],
  sourceDeviceName?: string,
): Promise<CloudPullResponse> {
  const { cloudSyncUrl, tabletDeviceName } = getNetworkConfig();
  const pullUrl = `${cloudSyncUrl}/pull`;
  const since = getLastCloudPullHead(cloudSyncUrl);

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(pullUrl, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tablet_device_name: tabletDeviceName,
        source_device_name: sourceDeviceName ?? null,
        since,
        candidate_valves: candidateValves,
      }),
    });
    if (!response.ok) {
      throw new Error(`Cloud pull HTTP ${response.status}`);
    }
    const data = (await response.json()) as CloudPullResponse;
    if (data.cloud_head_timestamp) {
      saveLastCloudPullHead(cloudSyncUrl, data.cloud_head_timestamp);
    }
    return data;
  } finally {
    window.clearTimeout(timeout);
  }
}

export interface CloudSyncReceipt {
  cloud_reference: string;
  cloud_delta?: Record<string, Array<Record<string, unknown>>>;
  remappings: ValveIdRemapping[];
  cloud_head_timestamp?: string;
  pulled_conflicts_count: number;
  next_available_tag?: string;
}

export type CloudSyncPhase = 'pulling' | 'rebasing' | 'pushing';

export async function syncBundleWithCloud(
  bundle: SyncExportBundle,
  options?: { onPhase?: (phase: CloudSyncPhase) => void },
): Promise<CloudSyncReceipt> {
  const { cloudSyncUrl, tabletDeviceName } = getNetworkConfig();

  // Git-style Step A: Pull Cloud head & check for offline IVLMF-XXXXXX ID collisions before pushing
  let pullResult: CloudPullResponse | null = null;
  let clientRemappings: ValveIdRemapping[] = [];
  let bundleToPush = bundle;

  options?.onPhase?.('pulling');
  try {
    const candidates = extractCandidateValves(bundle);
    pullResult = await pullCloudState(candidates, bundle.source_device_name);
    if (pullResult.conflicts.length > 0) {
      options?.onPhase?.('rebasing');
      clientRemappings = pullResult.conflicts;
      bundleToPush = rebaseBundleWithRemappings(bundle, clientRemappings);
    }
  } catch (err) {
    // Allow graceful fallback only if the remote cloud endpoint does not implement /pull (HTTP 404/405);
    // surface network/offline errors immediately so the user knows to switch to mobile data.
    const msg = err instanceof Error ? err.message : '';
    if (!/HTTP (404|405)\b/.test(msg)) {
      throw err;
    }
  }

  // Git-style Step B: Push rebased bundle atomically; Cloud lock resolves any simultaneous-push race
  options?.onPhase?.('pushing');
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(cloudSyncUrl, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bundle: bundleToPush,
        tablet_device_name: tabletDeviceName,
        pulled_cloud_head: pullResult?.cloud_head_timestamp ?? null,
        client_remappings: clientRemappings,
      }),
    });
    if (!response.ok) {
      throw new Error(`Cloud HTTP ${response.status}`);
    }
    const data = (await response.json()) as Partial<CloudSyncReceipt>;
    if (data.cloud_head_timestamp) {
      saveLastCloudPullHead(cloudSyncUrl, data.cloud_head_timestamp);
    }
    const finalRemappings =
      Array.isArray(data.remappings) && data.remappings.length > 0
        ? data.remappings
        : clientRemappings;
    const mergedDelta = mergeDeltaPayloads(pullResult?.cloud_delta, data.cloud_delta);

    return {
      cloud_reference: data.cloud_reference || `cloud-${bundle.sync_id.slice(0, 8)}`,
      cloud_delta: mergedDelta,
      remappings: finalRemappings,
      cloud_head_timestamp: data.cloud_head_timestamp ?? pullResult?.cloud_head_timestamp,
      pulled_conflicts_count: clientRemappings.length,
      next_available_tag: data.next_available_tag ?? pullResult?.next_available_tag,
    };
  } finally {
    window.clearTimeout(timeout);
  }
}
