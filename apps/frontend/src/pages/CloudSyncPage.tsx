import { ArrowRight, GitBranch } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { FloatingSyncGuide } from '@/components/sync/FloatingSyncGuide';
import { Button } from '@/components/ui/button';
import {
  exportDeltaFromJetson,
  fetchSyncPreview,
  fetchSyncStatus,
  getNetworkConfig,
  pullCloudState,
  sendCloudImportToJetson,
  sendSyncAckToJetson,
  subscribeNetworkConfig,
  syncBundleWithCloud,
  type CloudSyncPhase,
} from '@/lib/api';
import {
  applyRemappingsToCachedPassports,
  clearDeliveredCloudImport,
  clearDeliveredJetsonAck,
  listPendingAcks,
  listPendingImports,
  listPendingUploads,
  markBundleUploadedAndQueueJetsonAck,
  stageCloudImportForJetson,
  stageExportBundleForCloud,
  subscribeTabletDb,
  type PendingCloudImport,
  type PendingJetsonAck,
  type PendingUploadBundle,
} from '@/lib/tablet-db';
import type { SyncPreviewResponse, SyncStatusResponse, ValveIdRemapping } from '@/lib/types';

const PREVIEW_PAGE_SIZE = 5;

export function CloudSyncPage({ jetsonReachable }: { jetsonReachable: boolean }) {
  const tableCaptionId = useId();
  const previewCaptionId = useId();
  const previewPanelId = useId();

  const [netCfg, setNetCfg] = useState(() => getNetworkConfig());
  const [browserOnline, setBrowserOnline] = useState(() => navigator.onLine);
  const [jetsonSync, setJetsonSync] = useState<SyncStatusResponse | null>(null);
  const [loadingJetsonStatus, setLoadingJetsonStatus] = useState(false);
  const [loadingLocalQueues, setLoadingLocalQueues] = useState(true);

  const [uploads, setUploads] = useState<PendingUploadBundle[]>([]);
  const [acks, setAcks] = useState<PendingJetsonAck[]>([]);
  const [imports, setImports] = useState<PendingCloudImport[]>([]);
  const [recentRemappings, setRecentRemappings] = useState<ValveIdRemapping[]>([]);

  const [busyStep, setBusyStep] = useState<1 | 2 | 3 | null>(null);
  const [cloudPhase, setCloudPhase] = useState<CloudSyncPhase | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewPage, setPreviewPage] = useState(0);
  const [previewData, setPreviewData] = useState<SyncPreviewResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const loadLocalQueues = useCallback(async () => {
    try {
      const [u, a, i] = await Promise.all([
        listPendingUploads(),
        listPendingAcks(),
        listPendingImports(),
      ]);
      setUploads(u);
      setAcks(a);
      setImports(i);
    } finally {
      setLoadingLocalQueues(false);
    }
  }, []);

  const loadJetsonStatus = useCallback(async () => {
    if (!jetsonReachable) {
      setJetsonSync(null);
      setLoadingJetsonStatus(false);
      return;
    }
    setLoadingJetsonStatus(true);
    try {
      const status = await fetchSyncStatus();
      setJetsonSync(status);
    } catch {
      setJetsonSync(null);
    } finally {
      setLoadingJetsonStatus(false);
    }
  }, [jetsonReachable]);

  useEffect(() => {
    void loadLocalQueues();
    const unsubDb = subscribeTabletDb(() => void loadLocalQueues());
    const unsubCfg = subscribeNetworkConfig(() => setNetCfg(getNetworkConfig()));
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      unsubDb();
      unsubCfg();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [loadLocalQueues]);

  useEffect(() => {
    void loadJetsonStatus();
  }, [loadJetsonStatus]);

  const loadPreviewPage = useCallback(
    async (pageIdx: number) => {
      if (!jetsonReachable) {
        setPreviewData(null);
        return;
      }
      setLoadingPreview(true);
      try {
        const res = await fetchSyncPreview(PREVIEW_PAGE_SIZE, pageIdx * PREVIEW_PAGE_SIZE);
        setPreviewData(res);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to load pending changes');
        setPreviewData(null);
      } finally {
        setLoadingPreview(false);
      }
    },
    [jetsonReachable],
  );

  useEffect(() => {
    if (!previewOpen) return;
    if (!jetsonReachable) {
      setPreviewOpen(false);
      setPreviewData(null);
      return;
    }
    void loadPreviewPage(previewPage);
  }, [previewOpen, previewPage, jetsonReachable, loadPreviewPage]);

  const handleTogglePreview = () => {
    if (previewOpen) {
      setPreviewOpen(false);
    } else {
      setPreviewPage(0);
      setPreviewOpen(true);
    }
  };

  const readyUploads = uploads.filter((u) => u.status === 'READY_FOR_CLOUD');
  const readyPassportsCount = readyUploads.reduce((sum, u) => {
    const count =
      u.bundle.counts?.passports ??
      u.bundle.counts?.valves ??
      (Array.isArray(u.bundle.payload?.passports) ? u.bundle.payload.passports.length : 1);
    return sum + count;
  }, 0);
  const pendingPassportsCount = jetsonSync
    ? (jetsonSync.pending_changes_since_last_upload.passports ??
      jetsonSync.pending_changes_since_last_upload.valves ??
      0)
    : null;

  // Step 1: Pull unsynced passport changes from Jetson over workshop Wi-Fi into Tablet IndexedDB
  const handlePullFromJetson = async () => {
    setBusyStep(1);
    try {
      const bundle = await exportDeltaFromJetson();
      const passportCount =
        bundle.counts?.passports ??
        bundle.counts?.valves ??
        (bundle.total_records > 0 ? 1 : 0);
      if (bundle.total_records === 0) {
        await loadJetsonStatus();
        toast.info('No unsynced passports on Jetson');
        return;
      }
      await stageExportBundleForCloud(bundle);
      await loadJetsonStatus();
      toast.success(
        `Staged ${passportCount} ${passportCount === 1 ? 'passport' : 'passports'} on tablet`,
        {
          description: 'Disconnect from IVLMF hotspot and use mobile data to upload.',
        },
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to pull from Jetson');
    } finally {
      setBusyStep(null);
    }
  };

  // Step 2a: Git-style Pull-Before-Push & Upload staged passports from Tablet IndexedDB to Cloud
  const handleSyncWithCloud = async () => {
    if (readyUploads.length === 0) return;
    setBusyStep(2);
    setCloudPhase('pulling');
    try {
      let syncedPassports = 0;
      const allRemappings: ValveIdRemapping[] = [];

      for (const item of readyUploads) {
        const receipt = await syncBundleWithCloud(item.bundle, {
          onPhase: (phase) => setCloudPhase(phase),
        });
        await markBundleUploadedAndQueueJetsonAck(
          item.syncId,
          receipt.cloud_reference,
          netCfg.tabletDeviceName,
          receipt.remappings,
        );
        if (receipt.cloud_delta) {
          await stageCloudImportForJetson(receipt.cloud_reference, receipt.cloud_delta);
        }
        if (receipt.remappings.length > 0) {
          allRemappings.push(...receipt.remappings);
        }
        syncedPassports +=
          item.bundle.counts?.passports ?? item.bundle.counts?.valves ?? 1;
      }

      if (allRemappings.length > 0) {
        setRecentRemappings(allRemappings);
        toast.success(
          `Uploaded ${syncedPassports} ${syncedPassports === 1 ? 'passport' : 'passports'} · ${allRemappings.length} ID rearranged`,
          {
            description:
              'Reconnect to IVLMF hotspot and tap Confirm on Jetson to apply updated IDs and receipt.',
          },
        );
      } else {
        toast.success(
          `Uploaded ${syncedPassports} ${syncedPassports === 1 ? 'passport' : 'passports'} to cloud`,
          {
            description: 'Reconnect to IVLMF hotspot to deliver the receipt to Jetson.',
          },
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Cloud upload failed', {
        description: 'Make sure you disconnected from the IVLMF hotspot and enabled mobile data.',
      });
    } finally {
      setBusyStep(null);
      setCloudPhase(null);
    }
  };

  // Step 2b: Pull-only from Cloud when no uploads are staged (keeps local workbench ID sequence ahead of peers)
  const handlePullOnlyFromCloud = async () => {
    setBusyStep(2);
    setCloudPhase('pulling');
    try {
      const pullRes = await pullCloudState();
      if (pullRes.delta_record_count > 0) {
        await stageCloudImportForJetson(`cloud-pull-${pullRes.cloud_head_timestamp.slice(0, 19)}`, pullRes.cloud_delta);
        toast.success(`Pulled ${pullRes.delta_record_count} cloud updates`, {
          description: `Next free ID: ${pullRes.next_available_tag}. Reconnect to IVLMF to deliver to Jetson.`,
        });
      } else {
        toast.info('Cloud is already up to date', {
          description: `Next free ID: ${pullRes.next_available_tag}`,
        });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Cloud pull failed', {
        description: 'Disconnect from the IVLMF hotspot and use mobile data to reach Cloud.',
      });
    } finally {
      setBusyStep(null);
      setCloudPhase(null);
    }
  };

  // Step 3: Deliver Cloud receipts, ID rearrangements & peer updates back to Jetson
  const handleDeliverToJetson = async () => {
    if (acks.length === 0 && imports.length === 0) return;
    setBusyStep(3);
    try {
      const appliedAll: ValveIdRemapping[] = [];

      // Always deliver Acks FIRST so any Cloud-rearranged IDs rename locally before importing peer valves
      for (const ack of acks) {
        const ackRes = await sendSyncAckToJetson(ack.ackPayload);
        if (ackRes.applied_remappings && ackRes.applied_remappings.length > 0) {
          appliedAll.push(...ackRes.applied_remappings);
        }
        await clearDeliveredJetsonAck(ack.syncId);
      }

      for (const imp of imports) {
        const impRes = await sendCloudImportToJetson({
          cloud_reference: imp.cloudReference,
          tablet_device_name: netCfg.tabletDeviceName,
          payload: imp.payload,
        });
        if (impRes.local_remappings && impRes.local_remappings.length > 0) {
          appliedAll.push(...impRes.local_remappings);
        }
        await clearDeliveredCloudImport(imp.id);
      }

      if (appliedAll.length > 0) {
        await applyRemappingsToCachedPassports(appliedAll);
        setRecentRemappings(appliedAll);
      }

      await loadJetsonStatus();
      if (previewOpen) {
        setPreviewPage(0);
        void loadPreviewPage(0);
      }
      toast.success(
        appliedAll.length > 0
          ? `Confirmed on Jetson · ${appliedAll.length} ID updated`
          : 'Confirmed sync receipt on Jetson',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to deliver to Jetson', {
        description: 'Reconnect your tablet to IVLMF-Workshop Wi-Fi and try again.',
      });
    } finally {
      setBusyStep(null);
    }
  };

  const handleExportJsonBackup = () => {
    if (uploads.length === 0) return;
    const blob = new Blob([JSON.stringify(uploads.map((u) => u.bundle), null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ivlmf-sync-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const step3Count = acks.length + imports.length;
  const isHistoryLoading = loadingJetsonStatus || loadingLocalQueues;

  // Combine queued ack remappings (persisted in IndexedDB) + recently applied session remappings
  const pendingRemappings = acks.flatMap((a) => a.remappings ?? a.ackPayload.id_remappings ?? []);
  const displayedRemappingsMap = new Map<string, ValveIdRemapping>();
  for (const r of [...recentRemappings, ...pendingRemappings]) {
    displayedRemappingsMap.set(r.valve_id, r);
  }
  const displayedRemappings = Array.from(displayedRemappingsMap.values());

  // Build unified Sync History rows (Timestamp, Valves Involved, Status: Pulled | Uploaded | Confirmed)
  const ackIds = new Set(acks.map((a) => a.syncId));
  const localUploadMap = new Map(uploads.map((u) => [u.syncId, u]));
  const historyMap = new Map<
    string,
    {
      id: string;
      rawTimestamp: string;
      valvesCount: number;
      status: 'Pulled' | 'Uploaded' | 'Confirmed';
    }
  >();

  for (const u of uploads) {
    const vCount =
      u.bundle.counts?.valves ??
      (Array.isArray(u.bundle.payload?.valves) ? u.bundle.payload.valves.length : 1);
    const st: 'Pulled' | 'Uploaded' =
      u.status === 'UPLOADED_AWAITING_JETSON_ACK' || ackIds.has(u.syncId)
        ? 'Uploaded'
        : 'Pulled';
    historyMap.set(u.syncId, {
      id: u.syncId,
      rawTimestamp: u.exportedAt,
      valvesCount: vCount,
      status: st,
    });
  }

  for (const log of jetsonSync?.recent_sync_logs ?? []) {
    const localU = localUploadMap.get(log.sync_id);
    const localValves =
      localU?.bundle.counts?.valves ??
      (Array.isArray(localU?.bundle.payload?.valves)
        ? localU.bundle.payload.valves.length
        : undefined);
    const vCount =
      localValves ??
      (typeof log.valves_count === 'number' && log.valves_count > 0
        ? log.valves_count
        : (log.records_processed ?? 0) > 0
          ? 1
          : 0);

    let st: 'Pulled' | 'Uploaded' | 'Confirmed' = 'Pulled';
    if (log.sync_status === 'COMPLETED') {
      st = 'Confirmed';
    } else if (
      ackIds.has(log.sync_id) ||
      localU?.status === 'UPLOADED_AWAITING_JETSON_ACK'
    ) {
      st = 'Uploaded';
    }

    const ts =
      log.sync_completed_at ??
      log.sync_started_at ??
      localU?.exportedAt ??
      new Date().toISOString();

    historyMap.set(log.sync_id, {
      id: log.sync_id,
      rawTimestamp: ts,
      valvesCount: vCount,
      status: st,
    });
  }

  const syncHistoryRows = Array.from(historyMap.values()).sort((a, b) =>
    b.rawTimestamp.localeCompare(a.rawTimestamp),
  );

  const step2BusyLabel =
    cloudPhase === 'pulling'
      ? 'Pulling cloud IDs...'
      : cloudPhase === 'rebasing'
        ? 'Rearranging IDs...'
        : 'Uploading to cloud...';

  return (
    <div className="max-w-5xl w-full mx-auto px-6 md:px-10 pt-10 pb-36 space-y-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Cloud Sync</h1>

        {uploads.length > 0 && (
          <Button variant="outline" size="sm" onClick={handleExportJsonBackup}>
            Export JSON Backup
          </Button>
        )}
      </div>

      {/* 3-Step Data-Mule Courier Flow */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Step 1 */}
        <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-3">
            <span className="text-xs font-medium text-zinc-500">1 · Pull from Jetson</span>
            {loadingJetsonStatus || busyStep === 1 ? (
              <div className="space-y-2.5 animate-pulse">
                <div className="h-9 w-16 rounded-lg bg-zinc-200/80 dark:bg-zinc-800" />
                <div className="h-3.5 w-36 rounded bg-zinc-100 dark:bg-zinc-800/70" />
              </div>
            ) : (
              <>
                <div className="text-3xl font-semibold">
                  {pendingPassportsCount !== null ? pendingPassportsCount : '—'}
                </div>
                <p className="text-xs text-zinc-500">
                  {!jetsonReachable
                    ? 'Connect to IVLMF Wi-Fi'
                    : pendingPassportsCount === 0
                      ? 'All passports synced'
                      : pendingPassportsCount === 1
                        ? 'Unsynced passport on Jetson'
                        : 'Unsynced passports on Jetson'}
                </p>
              </>
            )}
          </div>

          <div className="space-y-2.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={previewOpen}
              aria-controls={previewPanelId}
              disabled={
                !jetsonReachable ||
                loadingJetsonStatus ||
                pendingPassportsCount === 0 ||
                busyStep !== null
              }
              onClick={handleTogglePreview}
              className="w-full"
            >
              {previewOpen ? 'Hide Changes' : 'View Changes'}
            </Button>

            <Button
              variant={pendingPassportsCount && pendingPassportsCount > 0 ? 'default' : 'outline'}
              disabled={
                !jetsonReachable ||
                loadingJetsonStatus ||
                pendingPassportsCount === 0 ||
                busyStep !== null
              }
              onClick={() => void handlePullFromJetson()}
              className="w-full"
            >
              {busyStep === 1 ? 'Pulling...' : 'Pull Changes'}
            </Button>
          </div>
        </div>

        {/* Step 2 */}
        <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-3">
            <span className="text-xs font-medium text-zinc-500">2 · Pull &amp; Push to Cloud</span>
            {loadingLocalQueues || busyStep === 2 ? (
              <div className="space-y-2.5 animate-pulse">
                <div className="h-9 w-14 rounded-lg bg-zinc-200/80 dark:bg-zinc-800" />
                <div className="h-3.5 w-40 rounded bg-zinc-100 dark:bg-zinc-800/70" />
              </div>
            ) : (
              <>
                <div className="text-3xl font-semibold text-[#DC3545]">{readyPassportsCount}</div>
                <p className="text-xs text-zinc-500 truncate">{netCfg.cloudSyncUrl}</p>
              </>
            )}
          </div>

          <div className="space-y-2.5">
            <Button
              variant={readyUploads.length > 0 ? 'default' : 'outline'}
              disabled={loadingLocalQueues || readyUploads.length === 0 || busyStep !== null}
              onClick={() => void handleSyncWithCloud()}
              className="w-full"
            >
              {busyStep === 2 ? step2BusyLabel : 'Pull & Upload to Cloud'}
            </Button>

            {readyUploads.length === 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loadingLocalQueues || busyStep !== null}
                onClick={() => void handlePullOnlyFromCloud()}
                className="w-full"
              >
                {busyStep === 2 ? 'Pulling...' : 'Pull Cloud Updates'}
              </Button>
            )}
          </div>
        </div>

        {/* Step 3 */}
        <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-3">
            <span className="text-xs font-medium text-zinc-500">3 · Deliver to Jetson</span>
            {loadingLocalQueues || busyStep === 3 ? (
              <div className="space-y-2.5 animate-pulse">
                <div className="h-9 w-14 rounded-lg bg-zinc-200/80 dark:bg-zinc-800" />
                <div className="h-3.5 w-36 rounded bg-zinc-100 dark:bg-zinc-800/70" />
              </div>
            ) : (
              <>
                <div className="text-3xl font-semibold">{step3Count}</div>
                <p className="text-xs text-zinc-500">
                  {acks.length} receipt(s) · {imports.length} import(s)
                </p>
              </>
            )}
          </div>

          <Button
            variant={step3Count > 0 && jetsonReachable ? 'default' : 'outline'}
            disabled={
              !jetsonReachable || loadingLocalQueues || step3Count === 0 || busyStep !== null
            }
            onClick={() => void handleDeliverToJetson()}
            className="w-full"
          >
            {busyStep === 3 ? 'Confirming...' : 'Confirm on Jetson'}
          </Button>
        </div>
      </div>

      {/* Rearranged IVLMF-XXXXXX IDs Notice (shown whenever Cloud reconciled a cross-workbench collision) */}
      {displayedRemappings.length > 0 && (
        <section
          aria-label="Rearranged Valve IDs"
          className="rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-5 space-y-3"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <GitBranch aria-hidden="true" className="w-4 h-4 text-amber-700 dark:text-amber-300" />
              <h2 className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                Cloud ID Reconciliation ({displayedRemappings.length})
              </h2>
            </div>
            {pendingRemappings.length === 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setRecentRemappings([])}
              >
                Dismiss
              </Button>
            )}
          </div>
          <p className="text-xs text-amber-900/90 dark:text-amber-200/90">
            Another offline workbench already claimed the same ID on the cloud. These passports were
            automatically rearranged so no duplicate IDs exist:
          </p>
          <ul className="space-y-1.5 text-xs">
            {displayedRemappings.map((r) => (
              <li
                key={r.valve_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/80 dark:border-amber-900/50 bg-white/80 dark:bg-zinc-900/70 px-3.5 py-2"
              >
                <span className="inline-flex items-center gap-2 font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                  <span className="line-through text-zinc-500">{r.old_valve_tag}</span>
                  <ArrowRight aria-hidden="true" className="w-3.5 h-3.5 text-[#DC3545]" />
                  <Link
                    to={`/passports?code=${encodeURIComponent(r.new_passport_number)}`}
                    className="text-[#DC3545] hover:underline"
                  >
                    {r.new_valve_tag}
                  </Link>
                </span>
                <span className="text-[11px] text-zinc-500">{r.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Paginated Pending Passports to Sync Table */}
      {previewOpen && (
        <div
          id={previewPanelId}
          className="ivlmf-deferred-section rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Passports to Sync
              </h2>
              {previewData && (
                <span className="text-xs px-2 py-0.5 rounded-full border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 tabular-nums">
                  {previewData.total_bundles}{' '}
                  {previewData.total_bundles === 1 ? 'passport' : 'passports'}
                </span>
              )}
            </div>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setPreviewOpen(false)}
            >
              Close
            </Button>
          </div>

          {loadingPreview ? (
            <div
              role="status"
              aria-label="Loading passports to sync"
              aria-busy="true"
              className="space-y-2.5 animate-pulse"
            >
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-5 gap-4 py-3 px-3 rounded-lg bg-zinc-100/80 dark:bg-zinc-800/50"
                >
                  <div className="h-3.5 w-24 rounded bg-zinc-200 dark:bg-zinc-700" />
                  <div className="h-3.5 w-12 rounded bg-zinc-200 dark:bg-zinc-700" />
                  <div className="h-3.5 w-20 rounded bg-zinc-200 dark:bg-zinc-700" />
                  <div className="h-3.5 w-28 rounded bg-zinc-200 dark:bg-zinc-700" />
                  <div className="h-3.5 w-16 rounded bg-zinc-200 dark:bg-zinc-700" />
                </div>
              ))}
            </div>
          ) : previewData && previewData.items.length > 0 ? (
            <>
              <div
                tabIndex={0}
                role="region"
                aria-labelledby={previewCaptionId}
                className="ivlmf-table-wrap"
              >
                <table className="text-left text-sm">
                  <caption id={previewCaptionId} className="sr-only">
                    Pending Passports to Sync
                  </caption>
                  <thead className="bg-zinc-50 dark:bg-zinc-900 text-xs text-zinc-500">
                    <tr>
                      <th scope="col" className="py-2.5 px-3 font-medium">
                        Passport / Valve
                      </th>
                      <th scope="col" className="py-2.5 px-3 font-medium">
                        Visit
                      </th>
                      <th scope="col" className="py-2.5 px-3 font-medium">
                        Test Date
                      </th>
                      <th scope="col" className="py-2.5 px-3 font-medium">
                        Set / 1st / 2nd / Reseat
                      </th>
                      <th scope="col" className="py-2.5 px-3 font-medium">
                        Result
                      </th>
                      <th scope="col" className="py-2.5 px-3 font-medium">
                        Condition
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80 text-xs">
                    {previewData.items.map((item) => {
                      const codeParam = item.passport_number ?? item.valve_tag;
                      const fmtP = (v: number | null) => (v !== null ? v.toFixed(1) : '—');
                      return (
                        <tr key={item.test_id}>
                          <th scope="row" className="py-3 px-3 font-semibold text-zinc-900 dark:text-zinc-100">
                            <Link
                              to={`/passports?code=${encodeURIComponent(codeParam)}`}
                              className="hover:text-[#DC3545] transition-colors"
                            >
                              {item.valve_tag}
                            </Link>
                            {item.secondary_reference && (
                              <span className="block text-[11px] font-normal text-zinc-500">
                                {item.secondary_reference}
                              </span>
                            )}
                          </th>
                          <td data-label="Visit" className="py-3 px-3 tabular-nums">
                            {item.visit_number > 0 ? `#${item.visit_number}` : 'New'}
                          </td>
                          <td data-label="Test Date" className="py-3 px-3 text-zinc-500 tabular-nums">
                            {item.test_date ? item.test_date.slice(0, 10) : '—'}
                          </td>
                          <td data-label="Pressures" className="py-3 px-3 tabular-nums">
                            {fmtP(item.required_set_pressure)} / {fmtP(item.pop_1_pressure)} /{' '}
                            {fmtP(item.pop_2_pressure)} / {fmtP(item.reseat_pressure)}
                          </td>
                          <td data-label="Result" className="py-3 px-3">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                item.test_result === 'FAIL'
                                  ? 'bg-red-50 text-[#DC3545] dark:bg-red-950/50'
                                  : item.test_result === 'INDETERMINATE'
                                    ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                    : item.test_result
                                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                      : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'
                              }`}
                            >
                              {item.test_result ?? 'Passport'}
                            </span>
                          </td>
                          <td data-label="Condition" className="py-3 px-3">
                            {item.predicted_condition
                              ? item.predicted_condition.replaceAll('_', ' ')
                              : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {(() => {
                const totalPages = Math.max(
                  1,
                  Math.ceil(previewData.total_bundles / PREVIEW_PAGE_SIZE),
                );
                const startIdx = previewPage * PREVIEW_PAGE_SIZE + 1;
                const endIdx = Math.min(
                  previewData.total_bundles,
                  previewPage * PREVIEW_PAGE_SIZE + previewData.items.length,
                );
                return (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-100 dark:border-zinc-800/80">
                    <span className="text-xs text-zinc-500 tabular-nums">
                      Showing {startIdx}–{endIdx} of {previewData.total_bundles}
                    </span>

                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={previewPage === 0 || loadingPreview}
                        onClick={() => setPreviewPage((p) => Math.max(0, p - 1))}
                      >
                        Previous
                      </Button>
                      <span className="text-xs font-medium text-zinc-500 px-1.5 tabular-nums">
                        Page {previewPage + 1} of {totalPages}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={previewPage + 1 >= totalPages || loadingPreview}
                        onClick={() => setPreviewPage((p) => p + 1)}
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                );
              })()}
            </>
          ) : (
            <p className="text-xs text-zinc-500 py-4 text-center">
              No unsynced bundles waiting on Jetson.
            </p>
          )}
        </div>
      )}

      {/* Collapsible Dropdown Table: Sync History */}
      <div className="ivlmf-deferred-section rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm overflow-hidden">
        <button
          type="button"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen((prev) => !prev)}
          className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-zinc-50/70 dark:hover:bg-zinc-800/40 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2.5">
            <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Sync History
            </span>
            {isHistoryLoading ? (
              <span className="h-4 w-7 rounded-full bg-zinc-200/80 dark:bg-zinc-800 animate-pulse" />
            ) : (
              <span className="text-xs px-2 py-0.5 rounded-full border border-zinc-200 dark:border-zinc-700 text-zinc-500">
                {syncHistoryRows.length}
              </span>
            )}
          </div>

          <span className="text-xs font-medium text-zinc-500">
            {historyOpen ? 'Hide ▴' : 'Show ▾'}
          </span>
        </button>

        {historyOpen && (
          <div className="px-6 pb-6 pt-2 border-t border-zinc-100 dark:border-zinc-800/80">
            {isHistoryLoading ? (
              <div
                role="status"
                aria-label="Loading sync history"
                aria-busy="true"
                className="space-y-2.5 pt-2 animate-pulse"
              >
                {[0, 1, 2].map((idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-3 gap-4 py-2.5 px-3 rounded-lg bg-zinc-100/80 dark:bg-zinc-800/50"
                  >
                    <div className="h-3.5 w-32 rounded bg-zinc-200 dark:bg-zinc-700" />
                    <div className="h-3.5 w-16 rounded bg-zinc-200 dark:bg-zinc-700" />
                    <div className="h-3.5 w-20 rounded bg-zinc-200 dark:bg-zinc-700" />
                  </div>
                ))}
              </div>
            ) : syncHistoryRows.length > 0 ? (
              <div
                tabIndex={0}
                role="region"
                aria-labelledby={tableCaptionId}
                className="ivlmf-table-wrap"
              >
                <table className="text-left text-sm">
                  <caption id={tableCaptionId} className="sr-only">
                    Sync History
                  </caption>
                  <thead className="bg-zinc-50 dark:bg-zinc-900 text-xs text-zinc-500">
                    <tr>
                      <th className="py-2.5 px-3 font-medium">Timestamp</th>
                      <th className="py-2.5 px-3 font-medium">Valves</th>
                      <th className="py-2.5 px-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80 text-xs">
                    {syncHistoryRows.map((row) => (
                      <tr key={row.id}>
                        <th scope="row" className="py-3 px-3 font-medium text-zinc-700 dark:text-zinc-300">
                          {row.rawTimestamp.slice(0, 16).replace('T', ' ')}
                        </th>
                        <td data-label="Valves" className="py-3 px-3">
                          {row.valvesCount} {row.valvesCount === 1 ? 'valve' : 'valves'}
                        </td>
                        <td data-label="Status" className="py-3 px-3">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium ${
                              row.status === 'Confirmed'
                                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : row.status === 'Uploaded'
                                  ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                  : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-zinc-500 py-4 text-center">No sync history yet.</p>
            )}
          </div>
        )}
      </div>

      {/* Floating Tablet Network Guide (Disconnect IVLMF Hotspot -> Mobile Data -> Reconnect for Receipt) */}
      <FloatingSyncGuide
        jetsonReachable={jetsonReachable}
        browserOnline={browserOnline}
        readyUploadsCount={readyUploads.length}
        pendingDeliveriesCount={step3Count}
      />
    </div>
  );
}
