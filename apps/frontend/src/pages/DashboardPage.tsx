import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { CreatePassportDialog } from '@/components/passports/CreatePassportDialog';
import { Button } from '@/components/ui/button';
import { lookupPassportOnJetson } from '@/lib/api';
import {
  getTabletStorageSummary,
  listCachedPassports,
  lookupOfflinePassport,
  subscribeTabletDb,
  tabletDb,
  type CachedPassportRecord,
  type TabletStorageSummary,
} from '@/lib/tablet-db';

export function DashboardPage({ jetsonReachable = false }: { jetsonReachable?: boolean }) {
  const navigate = useNavigate();
  const [storage, setStorage] = useState<TabletStorageSummary>({
    cachedPassportCount: 0,
    pendingCloudUploads: 0,
    pendingJetsonAcks: 0,
    pendingJetsonImports: 0,
    totalPendingCourierItems: 0,
  });
  const [cachedList, setCachedList] = useState<CachedPassportRecord[]>([]);
  const [loadingStorage, setLoadingStorage] = useState(true);
  const [quickCode, setQuickCode] = useState('');
  const [loadingLookup, setLoadingLookup] = useState(false);
  const [existingCode, setExistingCode] = useState('');
  const [loadingAddTest, setLoadingAddTest] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const [sum, items] = await Promise.all([
          getTabletStorageSummary(),
          listCachedPassports(6),
        ]);
        if (active) {
          setStorage(sum);
          const visible = items.filter((item) => {
            const tag = item.valveTag.toUpperCase();
            const sec = (item.detail.valve.secondary_reference ?? '').toUpperCase();
            return (
              !tag.startsWith('SN-') &&
              !tag.startsWith('ROW-') &&
              !sec.startsWith('SN-') &&
              !sec.startsWith('ROW-')
            );
          });
          setCachedList(visible);

          // Automatically upgrade any legacy pre-migration RV-* IndexedDB cache entries to IVLMF-XXXXXX
          const legacyItems = visible.filter(
            (item) =>
              item.valveTag.toUpperCase().startsWith('RV-') &&
              !item.detail.valve.secondary_reference,
          );
          if (legacyItems.length > 0) {
            void Promise.allSettled(
              legacyItems.map(async (legacy) => {
                const fresh = await lookupPassportOnJetson(legacy.valveTag);
                if (fresh.passport.passport_id !== legacy.passportId) {
                  await tabletDb.cachedPassports.delete(legacy.passportId);
                }
              }),
            );
          }
        }
      } finally {
        if (active) setLoadingStorage(false);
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

  const handleAddTestLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = existingCode.trim();
    if (!clean) return;
    setLoadingAddTest(true);
    try {
      const detail = await lookupPassportOnJetson(clean);
      const codeParam = detail.passport.passport_number ?? detail.valve.valve_tag;
      navigate(`/passports?code=${encodeURIComponent(codeParam)}&addTest=1`);
    } catch {
      const offlineHit = await lookupOfflinePassport(clean);
      if (offlineHit) {
        navigate(`/passports?code=${encodeURIComponent(offlineHit.passportNumber)}&addTest=1`);
      } else {
        toast.error(`Passport '${clean}' not found`);
      }
    } finally {
      setLoadingAddTest(false);
    }
  };

  return (
    <div className="max-w-5xl w-full mx-auto px-6 md:px-10 py-10 space-y-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>

        <div className="flex items-center gap-2.5">
          <Link to="/passports">
            <Button>Open Passports</Button>
          </Link>
          <Link to="/sync">
            {storage.totalPendingCourierItems > 0 ? (
              <Button variant="outline">Cloud Sync ({storage.totalPendingCourierItems})</Button>
            ) : (
              <Button variant="outline">Cloud Sync</Button>
            )}
          </Link>
        </div>
      </div>


      {/* Primary Workflow Cards: Create New Passport & Add Test to Existing Record */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="ivlmf-contain-card rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 flex flex-col justify-between gap-5">
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold">Create New Passport</h2>
            <p className="text-xs text-zinc-500">
              Register a new valve.
            </p>
          </div>
          <div className="flex items-center justify-between gap-3">
            <Button onClick={() => setCreateOpen(true)} disabled={!jetsonReachable}>
              New Passport
            </Button>
            {!jetsonReachable && (
              <span className="text-[11px] text-zinc-500">Requires Jetson link</span>
            )}
          </div>
        </div>

        <div className="ivlmf-contain-card rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 flex flex-col justify-between gap-5">
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold">Add Test to Existing Record</h2>
            <p className="text-xs text-zinc-500">
              Open an existing valve passport and log a new bench test.
            </p>
          </div>
          <form onSubmit={(e) => void handleAddTestLookup(e)} className="flex flex-wrap gap-2.5">
            <input
              type="text"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={existingCode}
              onChange={(e) => setExistingCode(e.target.value)}
              placeholder="IVLMF-000001 or RV-1936"
              className="flex-1 min-w-44 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
            />
            <Button type="submit" variant="outline" disabled={loadingAddTest}>
              {loadingAddTest ? 'Opening...' : 'Add Test'}
            </Button>
          </form>
        </div>
      </div>

      {/* Metrics (Jetson link status lives in the sidebar, no duplicate card here) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="ivlmf-contain-card rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-4">
          <span className="text-xs font-medium text-zinc-500">Cached Valve Passports</span>
          {loadingStorage ? (
            <div className="h-9 w-16 rounded-lg bg-zinc-200/80 dark:bg-zinc-800 animate-pulse" />
          ) : (
            <div className="text-3xl font-semibold">{storage.cachedPassportCount}</div>
          )}
          <p className="text-xs text-zinc-500">Stored locally on tablet</p>
        </div>

        <div className="ivlmf-contain-card rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-4">
          <span className="text-xs font-medium text-zinc-500">Pending Cloud Sync</span>
          <div className="grid grid-cols-3 gap-3 pt-0.5">
            <div>
              {loadingStorage ? (
                <div className="h-9 w-12 rounded-lg bg-zinc-200/80 dark:bg-zinc-800 animate-pulse" />
              ) : (
                <div className="text-3xl font-semibold text-[#DC3545]">
                  {storage.pendingCloudUploads}
                </div>
              )}
              <div className="text-[11px] text-zinc-500 mt-0.5">Outbox</div>
            </div>
            <div>
              {loadingStorage ? (
                <div className="h-9 w-12 rounded-lg bg-zinc-200/80 dark:bg-zinc-800 animate-pulse" />
              ) : (
                <div className="text-3xl font-semibold">{storage.pendingJetsonAcks}</div>
              )}
              <div className="text-[11px] text-zinc-500 mt-0.5">Receipts</div>
            </div>
            <div>
              {loadingStorage ? (
                <div className="h-9 w-12 rounded-lg bg-zinc-200/80 dark:bg-zinc-800 animate-pulse" />
              ) : (
                <div className="text-3xl font-semibold">{storage.pendingJetsonImports}</div>
              )}
              <div className="text-[11px] text-zinc-500 mt-0.5">Imports</div>
            </div>
          </div>
        </div>
      </div>


      {/* Quick Passport Lookup */}
      <div className="ivlmf-deferred-section rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-5">
        <h2 className="text-sm font-medium text-zinc-700 dark:text-zinc-300">Passport Lookup</h2>

        <form onSubmit={(e) => void handleQuickLookup(e)} className="flex flex-wrap gap-3">
          <input
            type="text"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={quickCode}
            onChange={(e) => setQuickCode(e.target.value)}
            placeholder="Valve ID, ref, or passport (e.g. IVLMF-000001 or RV-1936)"
            className="flex-1 min-w-56 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
          />
          <Button type="submit" disabled={loadingLookup}>
            {loadingLookup ? 'Loading...' : 'Lookup'}
          </Button>
        </form>

        {loadingLookup && (
          <div
            role="status"
            aria-label="Looking up passport"
            className="p-4 rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/50 flex items-center justify-between animate-pulse"
          >
            <div className="space-y-2">
              <div className="h-4 w-28 rounded bg-zinc-200 dark:bg-zinc-800" />
              <div className="h-3 w-44 rounded bg-zinc-200/70 dark:bg-zinc-800/70" />
            </div>
            <div className="h-5 w-14 rounded bg-zinc-200 dark:bg-zinc-800" />
          </div>
        )}

        {loadingStorage ? (
          <div className="pt-3 space-y-3 border-t border-zinc-100 dark:border-zinc-800/80">
            <div className="h-3.5 w-28 rounded bg-zinc-200/80 dark:bg-zinc-800 animate-pulse" />
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between p-3.5 rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/40 animate-pulse"
                >
                  <div className="h-4 w-20 rounded bg-zinc-200 dark:bg-zinc-800" />
                  <div className="h-3.5 w-10 rounded bg-zinc-200/70 dark:bg-zinc-800/70" />
                </div>
              ))}
            </div>
          </div>
        ) : (
          cachedList.length > 0 && (
            <div className="pt-3 space-y-3 border-t border-zinc-100 dark:border-zinc-800/80">
              <p className="text-xs font-medium text-zinc-500">Recent Passports</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {cachedList.map((item) => (
                  <Link
                    key={item.passportId}
                    to={`/passports?code=${encodeURIComponent(item.passportNumber)}`}
                    className="flex items-center justify-between p-3.5 rounded-xl border border-zinc-200/80 dark:border-zinc-800 hover:border-[#DC3545]/60 bg-zinc-50/50 dark:bg-zinc-950/40 transition-colors"
                  >
                    <div>
                      <span className="text-sm font-semibold block">{item.valveTag}</span>
                      {item.detail.valve.secondary_reference && (
                        <span className="text-[11px] text-zinc-500">
                          Ref: {item.detail.valve.secondary_reference}
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-zinc-500">
                      {item.healthScore !== null
                        ? `${(item.healthScore * 100).toFixed(0)}%`
                        : 'New'}
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          )
        )}
      </div>

      <CreatePassportDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(detail) => {
          const codeParam = detail.passport.passport_number ?? detail.valve.valve_tag;
          navigate(`/passports?code=${encodeURIComponent(codeParam)}`);
        }}
      />
    </div>
  );
}
