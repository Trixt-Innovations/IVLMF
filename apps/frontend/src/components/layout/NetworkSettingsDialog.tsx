import { ChevronDown, RefreshCw, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  fetchJetsonHealth,
  getNetworkConfig,
  resolveDefaultJetsonUrl,
  saveNetworkConfig,
  type NetworkEndpointsConfig,
} from '@/lib/api';
import type { HealthResponse } from '@/lib/types';

interface NetworkSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved?: () => void;
  jetsonReachable?: boolean;
  jetsonHealth?: HealthResponse | null;
  lastError?: string | null;
  browserOnline?: boolean;
}

export function NetworkSettingsDialog({
  open,
  onClose,
  onSaved,
  jetsonReachable = false,
  jetsonHealth = null,
  lastError = null,
  browserOnline = true,
}: NetworkSettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  const [form, setForm] = useState<NetworkEndpointsConfig>(() => getNetworkConfig());
  const [testing, setTesting] = useState(false);
  const [diagError, setDiagError] = useState<string | null>(lastError);

  useEffect(() => {
    setDiagError(lastError);
  }, [lastError]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      setForm(getNetworkConfig());
      setDiagError(lastError);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, lastError]);

  // Fallback for browsers (e.g. iPad Safari) without native <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const activeHostDisplay = form.useCustomJetsonUrl
    ? form.jetsonBaseUrl
    : `${resolveDefaultJetsonUrl()} (Auto)`;

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const saved = saveNetworkConfig(form);
    setForm(saved);
    toast.success('Network settings saved', {
      description: saved.useCustomJetsonUrl
        ? `Custom Jetson host: ${saved.jetsonBaseUrl}`
        : `Auto host: ${saved.jetsonBaseUrl}`,
    });
    onSaved?.();
    onClose();
  };

  const handleResetAuto = () => {
    const saved = saveNetworkConfig({
      useCustomJetsonUrl: false,
      jetsonBaseUrl: resolveDefaultJetsonUrl(),
    });
    setForm(saved);
    toast.success('Reset to automatic same-origin host', {
      description: saved.jetsonBaseUrl,
    });
    onSaved?.();
  };

  const handleTestJetson = async () => {
    const saved = saveNetworkConfig(form);
    setForm(saved);
    setTesting(true);
    setDiagError(null);
    try {
      const health = await fetchJetsonHealth();
      toast.success('Jetson Edge AI connected', {
        description: `Provider: ${health.ai_engine.active_execution_provider} · DB: ${
          health.database_connected ? 'Connected' : 'Degraded'
        }`,
      });
      onSaved?.();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Check IVLMF-Workshop Wi-Fi connection and host URL';
      setDiagError(message);
      toast.error('Could not reach Jetson backend', {
        description: message,
      });
    } finally {
      setTesting(false);
    }
  };

  const providerLabel = jetsonHealth?.ai_engine.active_execution_provider
    ? jetsonHealth.ai_engine.active_execution_provider.replace('ExecutionProvider', '')
    : '—';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="m-auto w-[min(92vw,32rem)] max-h-[88dvh] overflow-y-auto rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 p-0 shadow-2xl"
    >
      <div className="p-5 space-y-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-zinc-200 dark:border-zinc-800 pb-3">
          <div>
            <h1 id={titleId} className="text-base font-semibold">
              Jetson Link &amp; Connection Status
            </h1>
            <p className="text-xs text-zinc-500 mt-0.5">
              Live status for the local Jetson Edge AI unit and tablet network.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close connection status"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Primary Status Summary */}
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 p-3.5 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-zinc-700 dark:text-zinc-300">Jetson Edge Node</span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium ${
                jetsonReachable
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  jetsonReachable ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              {jetsonReachable ? 'Connected' : 'Offline'}
            </span>
          </div>

          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[11px] pt-1 border-t border-zinc-200/70 dark:border-zinc-800/80">
            <dt className="text-zinc-500">Target Host</dt>
            <dd className="text-right font-mono text-zinc-800 dark:text-zinc-200 truncate">
              {activeHostDisplay}
            </dd>

            <dt className="text-zinc-500">AI Engine</dt>
            <dd className="text-right text-zinc-800 dark:text-zinc-200">{providerLabel}</dd>

            <dt className="text-zinc-500">Edge Database</dt>
            <dd className="text-right text-zinc-800 dark:text-zinc-200">
              {jetsonHealth
                ? jetsonHealth.database_connected
                  ? 'Connected'
                  : 'Degraded'
                : '—'}
            </dd>

            {jetsonHealth?.edge_device_name && (
              <>
                <dt className="text-zinc-500">Edge Unit</dt>
                <dd className="text-right text-zinc-800 dark:text-zinc-200">
                  {jetsonHealth.edge_device_name}
                </dd>
              </>
            )}

            <dt className="text-zinc-500">Internet / Cloud</dt>
            <dd className="text-right text-zinc-800 dark:text-zinc-200">
              {browserOnline ? 'Available' : 'Offline'} ·{' '}
              {form.mockCloudMode ? 'Local Simulator' : 'Live Cloud'}
            </dd>
          </dl>

          {!jetsonReachable && diagError && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/40 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
              <strong className="font-semibold">Diagnostic:</strong> {diagError}
            </div>
          )}
        </div>

        {/* Primary Action Bar */}
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            size="sm"
            disabled={testing}
            onClick={() => void handleTestJetson()}
            className="gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
            {testing ? 'Checking Jetson...' : 'Reconnect / Test Link'}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>

        {/* Collapsed Admin / Advanced Settings */}
        <details className="group rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-950/40">
          <summary className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer list-none select-none">
            <span>Advanced Endpoint &amp; Sync Settings (Admin)</span>
            <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
          </summary>

          <form
            onSubmit={handleSave}
            className="px-3.5 pb-3.5 pt-2 space-y-3 text-sm border-t border-zinc-200 dark:border-zinc-800"
          >
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={form.useCustomJetsonUrl}
                onChange={(e) =>
                  setForm({
                    ...form,
                    useCustomJetsonUrl: e.target.checked,
                    jetsonBaseUrl: e.target.checked
                      ? form.jetsonBaseUrl || resolveDefaultJetsonUrl()
                      : resolveDefaultJetsonUrl(),
                  })
                }
                className="mt-0.5 h-4 w-4 rounded"
              />
              <span className="text-xs leading-relaxed">
                <strong className="font-semibold text-zinc-900 dark:text-zinc-100 block">
                  Override Jetson Host URL Manually
                </strong>
                <span className="text-zinc-500">
                  Leave unchecked to auto-connect to the current host ({resolveDefaultJetsonUrl()}).
                </span>
              </span>
            </label>

            {form.useCustomJetsonUrl && (
              <label className="block space-y-1">
                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Custom Jetson Host URL
                </span>
                <input
                  type="url"
                  required
                  value={form.jetsonBaseUrl}
                  onChange={(e) => setForm({ ...form, jetsonBaseUrl: e.target.value })}
                  placeholder="https://10.42.0.1"
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
                />
              </label>
            )}

            <label className="block space-y-1">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Cloud Sync Endpoint URL
              </span>
              <input
                type="url"
                required
                value={form.cloudSyncUrl}
                onChange={(e) => setForm({ ...form, cloudSyncUrl: e.target.value })}
                placeholder="https://cloud.ivlmf.example/api/sync"
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Tablet Courier Identifier
              </span>
              <input
                type="text"
                required
                value={form.tabletDeviceName}
                onChange={(e) => setForm({ ...form, tabletDeviceName: e.target.value })}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
              />
            </label>

            <label className="flex items-start gap-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={form.mockCloudMode}
                onChange={(e) => setForm({ ...form, mockCloudMode: e.target.checked })}
                className="mt-0.5 h-4 w-4 rounded"
              />
              <span className="text-xs leading-relaxed">
                <strong className="font-semibold text-zinc-900 dark:text-zinc-100 block">
                  Enable Local Cloud Simulator
                </strong>
                <span className="text-zinc-500">
                  Allows testing the full Jetson → Tablet → Cloud → Jetson sync round-trip before a
                  remote cloud server is deployed.
                </span>
              </span>
            </label>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
              <Button type="button" variant="outline" size="sm" onClick={handleResetAuto}>
                Reset to Auto
              </Button>
              <Button type="submit" size="sm">
                Save Settings
              </Button>
            </div>
          </form>
        </details>
      </div>
    </dialog>
  );
}
