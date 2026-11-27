import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { X, Wifi, Cloud, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  fetchJetsonHealth,
  getNetworkConfig,
  saveNetworkConfig,
  type NetworkEndpointsConfig,
} from '@/lib/api';

interface NetworkSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved?: () => void;
}

export function NetworkSettingsDialog({ open, onClose, onSaved }: NetworkSettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  const [form, setForm] = useState<NetworkEndpointsConfig>(() => getNetworkConfig());
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      setForm(getNetworkConfig());
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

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

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    saveNetworkConfig(form);
    toast.success('Network endpoints saved', {
      description: `Jetson target: ${form.jetsonBaseUrl}`,
    });
    onSaved?.();
    onClose();
  };

  const handleTestJetson = async () => {
    saveNetworkConfig(form);
    setTesting(true);
    try {
      const health = await fetchJetsonHealth();
      toast.success('Jetson Edge AI reachable', {
        description: `Provider: ${health.ai_engine.active_execution_provider} · DB: ${
          health.database_connected ? 'Connected' : 'Degraded'
        }`,
      });
      onSaved?.();
    } catch (err) {
      toast.error('Could not reach Jetson backend', {
        description: err instanceof Error ? err.message : 'Check Wi-Fi connection and URL',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="m-auto w-[min(92vw,32rem)] rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 p-0 shadow-2xl"
    >
      <form onSubmit={handleSave} className="p-5 space-y-4">
        <div className="flex items-start justify-between gap-3 border-b border-zinc-200 dark:border-zinc-800 pb-3">
          <div>
            <h1 id={titleId} className="text-base font-semibold">
              Dual-Network &amp; Edge AI Configuration
            </h1>
            <p className="text-xs text-zinc-500 mt-0.5">
              Configure local Jetson Workshop Wi-Fi and internet Cloud Sync endpoints.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close network settings"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 text-sm">
          <label className="block space-y-1">
            <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
              <Wifi className="w-3.5 h-3.5 text-[#DC3545]" />
              Jetson Nano Local Wi-Fi URL
            </span>
            <input
              type="url"
              required
              autoFocus
              value={form.jetsonBaseUrl}
              onChange={(e) => setForm({ ...form, jetsonBaseUrl: e.target.value })}
              placeholder="http://192.168.50.1:8000"
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
            />
            <span className="block text-[11px] text-zinc-500">
              Use <code>http://localhost:8000</code> during PC development, or your Jetson AP IP in
              the workshop.
            </span>
          </label>

          <label className="block space-y-1">
            <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
              <Cloud className="w-3.5 h-3.5 text-sky-500" />
              Cloud Sync Endpoint URL
            </span>
            <input
              type="url"
              required
              value={form.cloudSyncUrl}
              onChange={(e) => setForm({ ...form, cloudSyncUrl: e.target.value })}
              placeholder="https://cloud.trixt-ivlmf.example/api/sync"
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
        </div>

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={testing}
            onClick={() => void handleTestJetson()}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {testing ? 'Pinging Jetson...' : 'Test Jetson Link'}
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm">
              Save Endpoints
            </Button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
