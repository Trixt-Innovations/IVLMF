import { useCallback, useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  exportDeltaFromJetson,
  fetchSyncStatus,
  getNetworkConfig,
  sendCloudImportToJetson,
  sendSyncAckToJetson,
  subscribeNetworkConfig,
  syncBundleWithCloud,
} from '@/lib/api';
import {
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
import type { SyncStatusResponse } from '@/lib/types';

export function CloudSyncPage({ jetsonReachable }: { jetsonReachable: boolean }) {
  const tableCaptionId = useId();

  const [netCfg, setNetCfg] = useState(() => getNetworkConfig());
  const [jetsonSync, setJetsonSync] = useState<SyncStatusResponse | null>(null);
  const [loadingJetsonStatus, setLoadingJetsonStatus] = useState(false);
  const [loadingLocalQueues, setLoadingLocalQueues] = useState(true);

  const [uploads, setUploads] = useState<PendingUploadBundle[]>([]);
  const [acks, setAcks] = useState<PendingJetsonAck[]>([]);
  const [imports, setImports] = useState<PendingCloudImport[]>([]);

  const [busyStep, setBusyStep] = useState<1 | 2 | 3 | null>(null);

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
    return () => {
      unsubDb();
      unsubCfg();
    };
  }, [loadLocalQueues]);

  useEffect(() => {
    void loadJetsonStatus();
  }, [loadJetsonStatus]);

  const readyUploads = uploads.filter((u) => u.status === 'READY_FOR_CLOUD');
  const pendingJetsonTotal = jetsonSync
    ? Object.values(jetsonSync.pending_changes_since_last_upload).reduce((s, n) => s + n, 0)
    : null;

  // Step 1: Pull delta bundle from Jetson over workshop Wi-Fi into Tablet IndexedDB
  const handlePullFromJetson = async () => {
    setBusyStep(1);
    try {
      const bundle = await exportDeltaFromJetson();
      if (bundle.total_records === 0) {
        await loadJetsonStatus();
        toast.info('No unsynced records on Jetson');
        return;
      }
      await stageExportBundleForCloud(bundle);
      await loadJetsonStatus();
      toast.success(`Staged ${bundle.total_records} record(s) on tablet`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to pull from Jetson');
    } finally {
      setBusyStep(null);
    }
  };

  // Step 2: Upload staged bundles from Tablet IndexedDB to Cloud (or Simulator)
  const handleSyncWithCloud = async () => {
    if (readyUploads.length === 0) return;
    setBusyStep(2);
    try {
      let syncedCount = 0;
      for (const item of readyUploads) {
        const receipt = await syncBundleWithCloud(item.bundle);
        await markBundleUploadedAndQueueJetsonAck(
          item.syncId,
          receipt.cloud_reference,
          netCfg.tabletDeviceName,
        );
        if (receipt.cloud_delta) {
          await stageCloudImportForJetson(receipt.cloud_reference, receipt.cloud_delta);
        }
        syncedCount += 1;
      }
      toast.success(`Uploaded ${syncedCount} bundle(s) to cloud`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Cloud upload failed');
    } finally {
      setBusyStep(null);
    }
  };

  // Step 3: Deliver Cloud receipts & any downloaded updates back to Jetson
  const handleDeliverToJetson = async () => {
    if (acks.length === 0 && imports.length === 0) return;
    setBusyStep(3);
    try {
      let latestDatasetVer: string | null = null;
      let latestModelVer: string | null = null;
      for (const ack of acks) {
        const res = await sendSyncAckToJetson(ack.ackPayload);
        await clearDeliveredJetsonAck(ack.syncId);
        if (res.new_dataset_version && res.retrained_models_count && res.retrained_models_count > 0) {
          latestDatasetVer = res.new_dataset_version;
          latestModelVer = res.new_model_version ?? null;
        }
      }
      for (const imp of imports) {
        await sendCloudImportToJetson({
          cloud_reference: imp.cloudReference,
          tablet_device_name: netCfg.tabletDeviceName,
          payload: imp.payload,
        });
        await clearDeliveredCloudImport(imp.id);
      }
      await loadJetsonStatus();
      if (latestDatasetVer && latestModelVer) {
        toast.success(
          `Dataset ${latestDatasetVer} saved & Model ${latestModelVer} retrained (old versions archived)`,
        );
      } else {
        toast.success('Delivered sync receipts to Jetson');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to deliver to Jetson');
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

  return (
    <div className="max-w-5xl w-full mx-auto px-6 md:px-10 py-10 space-y-10">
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
                  {pendingJetsonTotal !== null ? pendingJetsonTotal : '—'}
                </div>
                <p className="text-xs text-zinc-500">
                  {!jetsonReachable
                    ? 'Connect to workshop Wi-Fi'
                    : pendingJetsonTotal === 0
                      ? 'All records synced'
                      : 'Unsynced items on Jetson'}
                </p>
              </>
            )}
          </div>

          <Button
            variant={pendingJetsonTotal && pendingJetsonTotal > 0 ? 'default' : 'outline'}
            disabled={
              !jetsonReachable ||
              loadingJetsonStatus ||
              pendingJetsonTotal === 0 ||
              busyStep !== null
            }
            onClick={() => void handlePullFromJetson()}
            className="w-full"
          >
            {busyStep === 1 ? 'Pulling...' : 'Pull Bundle'}
          </Button>
        </div>

        {/* Step 2 */}
        <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-3">
            <span className="text-xs font-medium text-zinc-500">2 · Sync with Cloud</span>
            {loadingLocalQueues || busyStep === 2 ? (
              <div className="space-y-2.5 animate-pulse">
                <div className="h-9 w-14 rounded-lg bg-zinc-200/80 dark:bg-zinc-800" />
                <div className="h-3.5 w-40 rounded bg-zinc-100 dark:bg-zinc-800/70" />
              </div>
            ) : (
              <>
                <div className="text-3xl font-semibold text-[#DC3545]">{readyUploads.length}</div>
                <p className="text-xs text-zinc-500 truncate">
                  {netCfg.mockCloudMode ? 'Local Simulator active' : netCfg.cloudSyncUrl}
                </p>
              </>
            )}
          </div>

          <Button
            variant={readyUploads.length > 0 ? 'default' : 'outline'}
            disabled={loadingLocalQueues || readyUploads.length === 0 || busyStep !== null}
            onClick={() => void handleSyncWithCloud()}
            className="w-full"
          >
            {busyStep === 2 ? 'Uploading...' : 'Upload to Cloud'}
          </Button>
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
            {busyStep === 3 ? 'Retraining & Saving...' : 'Confirm on Jetson'}
          </Button>
        </div>
      </div>

      {/* Active & Archived Dataset / Model Version Lineage */}
      {loadingJetsonStatus || busyStep === 3 ? (
        <div
          role="status"
          aria-label="Loading dataset and model version lineage"
          className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 animate-pulse"
        >
          <div className="flex items-center gap-6">
            <div className="h-4 w-44 rounded bg-zinc-200/80 dark:bg-zinc-800" />
            <div className="h-4 w-36 rounded bg-zinc-100 dark:bg-zinc-800/70" />
          </div>
          <div className="flex items-center gap-6">
            <div className="h-4 w-32 rounded bg-zinc-200/80 dark:bg-zinc-800" />
            <div className="h-4 w-36 rounded bg-zinc-100 dark:bg-zinc-800/70" />
          </div>
        </div>
      ) : (
        jetsonSync && (
          <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <div>
                <span className="text-zinc-500">Active Dataset: </span>
                <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                  IVLMF_TRIXT {jetsonSync.active_dataset_version ?? 'v2'}
                </span>
                {typeof jetsonSync.active_dataset_item_count === 'number' &&
                  jetsonSync.active_dataset_item_count > 0 && (
                    <span className="text-zinc-500">
                      {' '}
                      ({jetsonSync.active_dataset_item_count} tests)
                    </span>
                  )}
              </div>
              <div>
                <span className="text-zinc-500">Stored Dataset Copies: </span>
                <span className="font-medium text-zinc-700 dark:text-zinc-300">
                  {jetsonSync.archived_dataset_versions &&
                  jetsonSync.archived_dataset_versions.length > 0
                    ? jetsonSync.archived_dataset_versions.join(', ')
                    : 'None yet'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <div>
                <span className="text-zinc-500">Active AI Model: </span>
                <span className="font-semibold text-[#DC3545]">
                  {jetsonSync.active_model_version ?? 'v1'}
                </span>
              </div>
              <div>
                <span className="text-zinc-500">Stored Model Copies: </span>
                <span className="font-medium text-zinc-700 dark:text-zinc-300">
                  {jetsonSync.archived_model_versions &&
                  jetsonSync.archived_model_versions.length > 0
                    ? jetsonSync.archived_model_versions.join(', ')
                    : 'None yet'}
                </span>
              </div>
            </div>
          </div>
        )
      )}

      {/* Recent Jetson Sync Logs */}
      {loadingJetsonStatus ? (
        <div
          role="status"
          aria-label="Loading recent sync history"
          className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 p-6 space-y-4 animate-pulse"
        >
          <div className="h-4 w-36 rounded bg-zinc-200 dark:bg-zinc-800" />
          <div className="space-y-2.5 pt-2">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="h-9 w-full rounded-lg bg-zinc-100 dark:bg-zinc-800/60"
              />
            ))}
          </div>
        </div>
      ) : (
        jetsonSync &&
        jetsonSync.recent_sync_logs.length > 0 && (
        <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-4">
          <div
            tabIndex={0}
            role="region"
            aria-labelledby={tableCaptionId}
            className="ivlmf-table-wrap"
          >
            <table className="text-left text-sm">
              <caption
                id={tableCaptionId}
                className="text-left text-sm font-semibold pb-4 text-zinc-900 dark:text-zinc-100"
              >
                Recent Sync History
              </caption>
              <thead className="bg-zinc-50 dark:bg-zinc-900 text-xs text-zinc-500">
                <tr>
                  <th className="py-2.5 px-3 font-medium">Direction</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium">Records</th>
                  <th className="py-2.5 px-3 font-medium">Cloud Reference</th>
                  <th className="py-2.5 px-3 font-medium">Completed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80 text-xs">
                {jetsonSync.recent_sync_logs.map((log) => (
                  <tr key={log.sync_id}>
                    <th scope="row" className="py-3 px-3 font-semibold">
                      {log.sync_direction ?? '—'}
                    </th>
                    <td data-label="Status" className="py-3 px-3">
                      {log.sync_status ?? '—'}
                    </td>
                    <td data-label="Records" className="py-3 px-3">
                      {log.records_succeeded ?? 0} / {log.records_processed ?? 0}
                    </td>
                    <td data-label="Cloud Reference" className="py-3 px-3 text-zinc-500">
                      {log.cloud_reference ?? '—'}
                    </td>
                    <td data-label="Completed" className="py-3 px-3 text-zinc-500">
                      {log.sync_completed_at
                        ? log.sync_completed_at.slice(0, 16).replace('T', ' ')
                        : 'Pending'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        )
      )}
    </div>
  );
}
