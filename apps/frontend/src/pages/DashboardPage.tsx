import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { lookupPassportOnJetson } from '@/lib/api';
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
  const [quickCode, setQuickCode] = useState('');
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

  const handleQuickLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickCode.trim()) return;
    setLoadingLookup(true);
    try {
      const detail = await lookupPassportOnJetson(quickCode);
      toast.success(`Loaded ${detail.valve.valve_tag}`);
    } catch {
      const offlineHit = await lookupOfflinePassport(quickCode);
      if (offlineHit) {
        toast.info(`Loaded ${offlineHit.valveTag} from local cache`);
      } else {
        toast.error('Passport not found');
      }
    } finally {
      setLoadingLookup(false);
    }
  };

  const provider = jetsonHealth?.ai_engine.active_execution_provider
    ? jetsonHealth.ai_engine.active_execution_provider.replace('ExecutionProvider', '')
    : null;

  return (
    <div className="max-w-5xl w-full mx-auto px-6 md:px-10 py-10 space-y-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>

        <div className="flex items-center gap-2.5">
          <Link to="/passports">
            <Button>Scan Passport</Button>
          </Link>
          <Link to="/sync">
            <Button variant="outline">Sync ({storage.totalPendingCourierItems})</Button>
          </Link>
        </div>
      </div>

      {/* Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-4">
          <span className="text-xs font-medium text-zinc-500">Jetson Server</span>
          <div className="flex items-center gap-2.5">
            <span
              className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                jetsonReachable ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
            <span className="text-2xl font-semibold">
              {jetsonReachable ? 'Connected' : 'Offline'}
            </span>
          </div>
          <p className="text-xs text-zinc-500">
            {jetsonReachable ? `${provider || 'Ready'} · DB Active` : 'Using tablet cache'}
          </p>
        </div>

        <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-4">
          <span className="text-xs font-medium text-zinc-500">Cached Passports</span>
          <div className="text-2xl font-semibold">{storage.cachedPassportCount}</div>
          <p className="text-xs text-zinc-500">Available offline</p>
        </div>

        <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-4">
          <span className="text-xs font-medium text-zinc-500">Pending Sync</span>
          <div className="grid grid-cols-3 gap-3 pt-0.5">
            <div>
              <div className="text-2xl font-semibold text-[#DC3545]">
                {storage.pendingCloudUploads}
              </div>
              <div className="text-[11px] text-zinc-500 mt-0.5">Cloud</div>
            </div>
            <div>
              <div className="text-2xl font-semibold">{storage.pendingJetsonAcks}</div>
              <div className="text-[11px] text-zinc-500 mt-0.5">Receipts</div>
            </div>
            <div>
              <div className="text-2xl font-semibold">{storage.pendingJetsonImports}</div>
              <div className="text-[11px] text-zinc-500 mt-0.5">Imports</div>
            </div>
          </div>
        </div>
      </div>

      {/* Quick Lookup */}
      <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-5">
        <h2 className="text-sm font-medium text-zinc-700 dark:text-zinc-300">Quick Lookup</h2>

        <form onSubmit={(e) => void handleQuickLookup(e)} className="flex flex-wrap gap-3">
          <input
            type="text"
            value={quickCode}
            onChange={(e) => setQuickCode(e.target.value)}
            placeholder="Valve tag or passport ID (e.g. RV-1936)"
            className="flex-1 min-w-56 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
          />
          <Button type="submit" disabled={loadingLookup}>
            {loadingLookup ? 'Loading...' : 'Lookup'}
          </Button>
        </form>

        {cachedList.length > 0 && (
          <div className="pt-3 space-y-3 border-t border-zinc-100 dark:border-zinc-800/80">
            <p className="text-xs font-medium text-zinc-500">Recent</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {cachedList.map((item) => (
                <Link
                  key={item.passportId}
                  to={`/passports?code=${encodeURIComponent(item.passportNumber)}`}
                  className="flex items-center justify-between p-3.5 rounded-xl border border-zinc-200/80 dark:border-zinc-800 hover:border-[#DC3545]/60 bg-zinc-50/50 dark:bg-zinc-950/40 transition-colors"
                >
                  <span className="text-sm font-semibold">{item.valveTag}</span>
                  <span className="text-xs text-zinc-500">
                    {item.healthScore !== null
                      ? `${(item.healthScore * 100).toFixed(0)}%`
                      : 'New'}
                  </span>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
