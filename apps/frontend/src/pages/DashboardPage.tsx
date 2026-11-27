import {
  Cpu,
  Database,
  QrCode,
  RefreshCw,
  HardDrive,
  Search,
  CheckCircle2,
  AlertCircle,
  ArrowRight,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { getNetworkConfig, lookupPassportOnJetson } from '@/lib/api';
import {
  getTabletStorageSummary,
  listCachedPassports,
  lookupOfflinePassport,
  subscribeTabletDb,
  type CachedPassportRecord,
  type TabletStorageSummary,
} from '@/lib/tablet-db';
import type { HealthResponse } from '@/lib/types';

export function DashboardPage({
  jetsonReachable,
  jetsonHealth,
}: {
  jetsonReachable: boolean;
  jetsonHealth: HealthResponse | null;
}) {
  const [storage, setStorage] = useState<TabletStorageSummary>({
    cachedPassportCount: 0,
    pendingCloudUploads: 0,
    pendingJetsonAcks: 0,
    pendingJetsonImports: 0,
    totalPendingCourierItems: 0,
  });
  const [cachedList, setCachedList] = useState<CachedPassportRecord[]>([]);
  const [quickCode, setQuickCode] = useState('RV-1936');
  const [loadingLookup, setLoadingLookup] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      const [sum, items] = await Promise.all([
        getTabletStorageSummary(),
        listCachedPassports(6),
      ]);
      if (active) {
        setStorage(sum);
        setCachedList(items);
      }
    };
    void load();
    const unsub = subscribeTabletDb(() => void load());
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const handleQuickCacheTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickCode.trim()) return;
    setLoadingLookup(true);
    try {
      const detail = await lookupPassportOnJetson(quickCode);
      toast.success(`Cached ${detail.valve.valve_tag} in Tablet IndexedDB`, {
        description: detail.has_history
          ? `${detail.visits.length} visit(s), Health Score: ${
              detail.twin_state?.health_score ?? 'N/A'
            }`
          : 'Empty passport ready for backfill or new test',
      });
    } catch {
      const offlineHit = await lookupOfflinePassport(quickCode);
      if (offlineHit) {
        toast.info(`Loaded ${offlineHit.valveTag} from Offline Tablet Cache`, {
          description: `Cached at ${new Date(offlineHit.cachedAt).toLocaleTimeString()}`,
        });
      } else {
        toast.error('Passport not found on Jetson or local cache', {
          description: 'Connect to Jetson Wi-Fi or verify the passport/valve tag.',
        });
      }
    } finally {
      setLoadingLookup(false);
    }
  };

  const netCfg = getNetworkConfig();

  return (
    <div className="max-w-6xl w-full mx-auto px-4 md:px-6 py-6 space-y-6">
      {/* Hero Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#DC3545]">
            IVLMF Offline-First Workshop Companion
          </span>
          <h1 className="text-2xl font-bold tracking-tight mt-0.5">
            Edge AI &amp; Digital Valve Passport Hub
          </h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400 mt-1">
            Operates locally over Jetson Wi-Fi with IndexedDB tablet persistence for offline Cloud
            Sync.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link to="/passports">
            <Button>
              <QrCode className="w-4 h-4" />
              Scan or Create Passport
            </Button>
          </Link>
          <Link to="/sync">
            <Button variant="outline">
              <RefreshCw className="w-4 h-4" />
              Sync Courier ({storage.totalPendingCourierItems})
            </Button>
          </Link>
        </div>
      </div>

      {/* Status Grid: Jetson Edge AI + Tablet IndexedDB */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Card 1: Jetson Link & ONNX Engine */}
        <div className="rounded-2xl border border-zinc-200/90 dark:border-zinc-800 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-sm p-5 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
              Jetson Workshop Server
            </span>
            <Cpu className="w-4 h-4 text-[#DC3545]" />
          </div>

          <div className="flex items-center gap-2">
            {jetsonReachable ? (
              <>
                <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
                <span className="text-lg font-bold">Connected</span>
              </>
            ) : (
              <>
                <AlertCircle className="w-5 h-5 text-amber-500 shrink-0" />
                <span className="text-lg font-bold">Offline Mode</span>
              </>
            )}
          </div>

          <div className="text-xs text-zinc-500 space-y-1 pt-1 border-t border-zinc-100 dark:border-zinc-800">
            <p className="truncate">
              <strong className="text-zinc-700 dark:text-zinc-300">Endpoint:</strong>{' '}
              {netCfg.jetsonBaseUrl}
            </p>
            <p>
              <strong className="text-zinc-700 dark:text-zinc-300">AI Provider:</strong>{' '}
              {jetsonHealth?.ai_engine.active_execution_provider ?? 'Awaiting link'}
            </p>
            <p>
              <strong className="text-zinc-700 dark:text-zinc-300">PostgreSQL:</strong>{' '}
              {jetsonHealth
                ? jetsonHealth.database_connected
                  ? 'Connected'
                  : 'Disconnected'
                : 'Unverified'}
            </p>
          </div>
        </div>

        {/* Card 2: Tablet IndexedDB Cache */}
        <div className="rounded-2xl border border-zinc-200/90 dark:border-zinc-800 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-sm p-5 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
              Tablet Offline Cache
            </span>
            <HardDrive className="w-4 h-4 text-[#DC3545]" />
          </div>

          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold">{storage.cachedPassportCount}</span>
            <span className="text-xs text-zinc-500">passports saved in IndexedDB</span>
          </div>

          <p className="text-xs text-zinc-500 pt-1 border-t border-zinc-100 dark:border-zinc-800 leading-relaxed">
            Cached valve histories and AI predictions stay readable on this tablet even after
            disconnecting from workshop Wi-Fi.
          </p>
        </div>

        {/* Card 3: Data-Mule Sync Outbox/Inbox */}
        <div className="rounded-2xl border border-zinc-200/90 dark:border-zinc-800 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-sm p-5 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
              Data-Mule Courier Queue
            </span>
            <Database className="w-4 h-4 text-[#DC3545]" />
          </div>

          <div className="grid grid-cols-3 gap-2 text-center pt-0.5">
            <div className="rounded-xl bg-zinc-100/80 dark:bg-zinc-800/70 p-2">
              <div className="text-lg font-bold text-[#DC3545]">{storage.pendingCloudUploads}</div>
              <div className="text-[10px] uppercase text-zinc-500">To Cloud</div>
            </div>
            <div className="rounded-xl bg-zinc-100/80 dark:bg-zinc-800/70 p-2">
              <div className="text-lg font-bold">{storage.pendingJetsonAcks}</div>
              <div className="text-[10px] uppercase text-zinc-500">Acks</div>
            </div>
            <div className="rounded-xl bg-zinc-100/80 dark:bg-zinc-800/70 p-2">
              <div className="text-lg font-bold">{storage.pendingJetsonImports}</div>
              <div className="text-[10px] uppercase text-zinc-500">To Jetson</div>
            </div>
          </div>

          <p className="text-xs text-zinc-500 pt-1 border-t border-zinc-100 dark:border-zinc-800">
            Tablet ID: <strong className="text-zinc-700 dark:text-zinc-300">{netCfg.tabletDeviceName}</strong>
          </p>
        </div>
      </div>

      {/* Quick Passport Lookup & Offline IndexedDB Cache Tester */}
      <div className="rounded-2xl border border-zinc-200/90 dark:border-zinc-800 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-sm p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">Quick Passport Fetch &amp; Offline Cache</h2>
            <p className="text-xs text-zinc-500">
              Enter a QR URI, passport number, or valve tag to pull from Jetson (or fallback to
              IndexedDB when offline).
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleQuickCacheTest(e)} className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-56">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={quickCode}
              onChange={(e) => setQuickCode(e.target.value)}
              placeholder="e.g. ivlmf://passport/DVP-RV-1936 or RV-1936"
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
            />
          </div>
          <Button type="submit" disabled={loadingLookup}>
            {loadingLookup ? 'Checking...' : 'Fetch & Cache Passport'}
          </Button>
        </form>

        {cachedList.length > 0 && (
          <div className="pt-2 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
              Recently Cached on This Tablet
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {cachedList.map((item) => (
                <Link
                  key={item.passportId}
                  to={`/passports?code=${encodeURIComponent(item.passportNumber)}`}
                  className="flex items-center justify-between p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 hover:border-[#DC3545]/60 bg-zinc-50/60 dark:bg-zinc-950/40 transition-colors"
                >
                  <div>
                    <p className="text-sm font-semibold">{item.valveTag}</p>
                    <p className="text-[11px] text-zinc-500">
                      {item.passportNumber} ·{' '}
                      {item.healthScore !== null
                        ? `Health ${(item.healthScore * 100).toFixed(1)}%`
                        : 'No history'}
                    </p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-zinc-400" />
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
