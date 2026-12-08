import Dexie, { type EntityTable } from 'dexie';
import type {
  PassportDetailResponse,
  SyncAckRequest,
  SyncExportBundle,
  ValveIdRemapping,
} from '@/lib/types';

export interface CachedPassportRecord {
  passportId: string;
  valveId: string;
  valveTag: string;
  passportNumber: string;
  qrCodeValue: string;
  hasHistory: boolean;
  healthScore: number | null;
  operationalStatus: string;
  cachedAt: string;
  detail: PassportDetailResponse;
}

export interface PendingUploadBundle {
  syncId: string;
  exportedAt: string;
  totalRecords: number;
  status: 'READY_FOR_CLOUD' | 'UPLOADED_AWAITING_JETSON_ACK';
  cloudReference: string | null;
  bundle: SyncExportBundle;
}

export interface PendingJetsonAck {
  syncId: string;
  queuedAt: string;
  ackPayload: SyncAckRequest;
  remappings?: ValveIdRemapping[];
}

export interface PendingCloudImport {
  id: string;
  pulledAt: string;
  cloudReference: string | null;
  recordCount: number;
  payload: Record<string, Array<Record<string, unknown>>>;
}

class IvlmfTabletDatabase extends Dexie {
  cachedPassports!: EntityTable<CachedPassportRecord, 'passportId'>;
  pendingUploads!: EntityTable<PendingUploadBundle, 'syncId'>;
  pendingAcks!: EntityTable<PendingJetsonAck, 'syncId'>;
  pendingImports!: EntityTable<PendingCloudImport, 'id'>;

  constructor() {
    super('ivlmf_tablet_store_v1');
    this.version(1).stores({
      cachedPassports: 'passportId, valveId, valveTag, passportNumber, qrCodeValue, cachedAt',
      pendingUploads: 'syncId, status, exportedAt',
      pendingAcks: 'syncId, queuedAt',
      pendingImports: 'id, pulledAt',
    });
  }
}

export const tabletDb = new IvlmfTabletDatabase();

type DbListener = () => void;
const listeners = new Set<DbListener>();

export function notifyTabletDbChanged(): void {
  for (const fn of listeners) {
    fn();
  }
}

export function subscribeTabletDb(listener: DbListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface TabletStorageSummary {
  cachedPassportCount: number;
  pendingCloudUploads: number;
  pendingJetsonAcks: number;
  pendingJetsonImports: number;
  totalPendingCourierItems: number;
}

export async function getTabletStorageSummary(): Promise<TabletStorageSummary> {
  const [cachedPassportCount, pendingCloudUploads, pendingJetsonAcks, pendingJetsonImports] =
    await Promise.all([
      tabletDb.cachedPassports.count(),
      tabletDb.pendingUploads.where('status').equals('READY_FOR_CLOUD').count(),
      tabletDb.pendingAcks.count(),
      tabletDb.pendingImports.count(),
    ]);

  return {
    cachedPassportCount,
    pendingCloudUploads,
    pendingJetsonAcks,
    pendingJetsonImports,
    totalPendingCourierItems: pendingCloudUploads + pendingJetsonAcks + pendingJetsonImports,
  };
}

export async function cachePassportDetail(detail: PassportDetailResponse): Promise<void> {
  const passportNumber = detail.passport.passport_number ?? `DVP-${detail.valve.valve_tag}`;
  const qrCodeValue = detail.passport.qr_code_value ?? `ivlmf://passport/${passportNumber}`;

  await tabletDb.cachedPassports.put({
    passportId: detail.passport.passport_id,
    valveId: detail.valve.valve_id,
    valveTag: detail.valve.valve_tag.toUpperCase(),
    passportNumber: passportNumber.toUpperCase(),
    qrCodeValue,
    hasHistory: detail.has_history,
    healthScore: detail.twin_state?.health_score ?? null,
    operationalStatus: detail.valve.operational_status,
    cachedAt: new Date().toISOString(),
    detail,
  });
  notifyTabletDbChanged();
}

export async function lookupOfflinePassport(
  rawCode: string,
): Promise<CachedPassportRecord | undefined> {
  const trimmed = rawCode.trim();
  if (!trimmed) return undefined;

  const byQr = await tabletDb.cachedPassports.where('qrCodeValue').equals(trimmed).first();
  if (byQr) return byQr;

  const byId = await tabletDb.cachedPassports.get(trimmed);
  if (byId) return byId;

  const stripped = trimmed.toLowerCase().startsWith('ivlmf://passport/')
    ? trimmed.slice('ivlmf://passport/'.length).trim().toUpperCase()
    : trimmed.toUpperCase();

  const byNum = await tabletDb.cachedPassports.where('passportNumber').equals(stripped).first();
  if (byNum) return byNum;

  const byTag = await tabletDb.cachedPassports.where('valveTag').equals(stripped).first();
  if (byTag) return byTag;

  const byRvTag = await tabletDb.cachedPassports.where('valveTag').equals(`RV-${stripped}`).first();
  if (byRvTag) return byRvTag;

  const allCached = await tabletDb.cachedPassports.toArray();
  return allCached.find((rec) => {
    const sec = (rec.detail.valve.secondary_reference ?? '').toUpperCase();
    return sec === stripped || sec === `RV-${stripped}`;
  });
}

export async function listCachedPassports(limit = 20): Promise<CachedPassportRecord[]> {
  const staleHidden = await tabletDb.cachedPassports
    .filter((rec) => {
      const tag = rec.valveTag.toUpperCase();
      const sec = (rec.detail.valve.secondary_reference ?? '').toUpperCase();
      return (
        tag.startsWith('SN-') ||
        tag.startsWith('ROW-') ||
        sec.startsWith('SN-') ||
        sec.startsWith('ROW-')
      );
    })
    .toArray();
  if (staleHidden.length > 0) {
    await tabletDb.cachedPassports.bulkDelete(staleHidden.map((r) => r.passportId));
    notifyTabletDbChanged();
  }
  return tabletDb.cachedPassports.orderBy('cachedAt').reverse().limit(limit).toArray();
}

export async function stageExportBundleForCloud(bundle: SyncExportBundle): Promise<void> {
  await tabletDb.transaction('rw', tabletDb.pendingUploads, async () => {
    const existingReady = await tabletDb.pendingUploads
      .where('status')
      .equals('READY_FOR_CLOUD')
      .toArray();
    for (const item of existingReady) {
      if (
        item.syncId !== bundle.sync_id &&
        item.bundle.source_device_name === bundle.source_device_name
      ) {
        await tabletDb.pendingUploads.delete(item.syncId);
      }
    }

    await tabletDb.pendingUploads.put({
      syncId: bundle.sync_id,
      exportedAt: bundle.exported_at,
      totalRecords: bundle.total_records,
      status: 'READY_FOR_CLOUD',
      cloudReference: null,
      bundle,
    });
  });
  notifyTabletDbChanged();
}

export async function applyRemappingsToCachedPassports(
  remappings: ValveIdRemapping[],
): Promise<void> {
  if (remappings.length === 0) return;
  const byValveId = new Map(remappings.map((r) => [r.valve_id, r]));

  await tabletDb.transaction('rw', tabletDb.cachedPassports, async () => {
    for (const [valveId, remap] of byValveId.entries()) {
      const matches = await tabletDb.cachedPassports.where('valveId').equals(valveId).toArray();
      for (const rec of matches) {
        const updatedDetail: PassportDetailResponse = {
          ...rec.detail,
          valve: {
            ...rec.detail.valve,
            valve_tag: remap.new_valve_tag,
          },
          passport: {
            ...rec.detail.passport,
            passport_number: remap.new_passport_number,
            qr_code_value: remap.new_qr_code_value,
          },
        };
        await tabletDb.cachedPassports.put({
          ...rec,
          valveTag: remap.new_valve_tag.toUpperCase(),
          passportNumber: remap.new_passport_number.toUpperCase(),
          qrCodeValue: remap.new_qr_code_value,
          cachedAt: new Date().toISOString(),
          detail: updatedDetail,
        });
      }
    }
  });
  notifyTabletDbChanged();
}

export async function markBundleUploadedAndQueueJetsonAck(
  syncId: string,
  cloudReference: string,
  tabletDeviceName: string,
  idRemappings: ValveIdRemapping[] = [],
): Promise<void> {
  await tabletDb.transaction('rw', tabletDb.pendingUploads, tabletDb.pendingAcks, async () => {
    const existing = await tabletDb.pendingUploads.get(syncId);
    if (existing) {
      await tabletDb.pendingUploads.put({
        ...existing,
        status: 'UPLOADED_AWAITING_JETSON_ACK',
        cloudReference,
      });
    }
    await tabletDb.pendingAcks.put({
      syncId,
      queuedAt: new Date().toISOString(),
      remappings: idRemappings,
      ackPayload: {
        sync_id: syncId,
        sync_status: 'COMPLETED',
        cloud_reference: cloudReference,
        tablet_device_name: tabletDeviceName,
        id_remappings: idRemappings,
      },
    });
  });
  if (idRemappings.length > 0) {
    await applyRemappingsToCachedPassports(idRemappings);
  }
  notifyTabletDbChanged();
}

export async function clearDeliveredJetsonAck(syncId: string): Promise<void> {
  await tabletDb.transaction('rw', tabletDb.pendingUploads, tabletDb.pendingAcks, async () => {
    await tabletDb.pendingAcks.delete(syncId);
    await tabletDb.pendingUploads.delete(syncId);
  });
  notifyTabletDbChanged();
}

export async function listPendingUploads(): Promise<PendingUploadBundle[]> {
  // Automatically prune legacy 0-record or full-seed (>3000 records) bundles staged before incremental-only fix
  const staleItems = await tabletDb.pendingUploads
    .filter((u) => u.totalRecords === 0 || u.totalRecords >= 3000)
    .toArray();
  if (staleItems.length > 0) {
    await tabletDb.transaction('rw', tabletDb.pendingUploads, tabletDb.pendingAcks, async () => {
      for (const z of staleItems) {
        await tabletDb.pendingUploads.delete(z.syncId);
        await tabletDb.pendingAcks.delete(z.syncId);
      }
    });
    notifyTabletDbChanged();
  }
  return tabletDb.pendingUploads.orderBy('exportedAt').reverse().toArray();
}

export async function listPendingAcks(): Promise<PendingJetsonAck[]> {
  return tabletDb.pendingAcks.orderBy('queuedAt').toArray();
}

export async function listPendingImports(): Promise<PendingCloudImport[]> {
  return tabletDb.pendingImports.orderBy('pulledAt').toArray();
}

export async function stageCloudImportForJetson(
  cloudReference: string | null,
  payload: Record<string, Array<Record<string, unknown>>>,
): Promise<void> {
  const recordCount = Object.values(payload).reduce(
    (acc, items) => acc + (Array.isArray(items) ? items.length : 0),
    0,
  );
  if (recordCount === 0) return;

  await tabletDb.pendingImports.put({
    id: crypto.randomUUID(),
    pulledAt: new Date().toISOString(),
    cloudReference,
    recordCount,
    payload,
  });
  notifyTabletDbChanged();
}

export async function clearDeliveredCloudImport(id: string): Promise<void> {
  await tabletDb.pendingImports.delete(id);
  notifyTabletDbChanged();
}
