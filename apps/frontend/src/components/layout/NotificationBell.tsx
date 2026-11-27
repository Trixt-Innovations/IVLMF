import { Bell, CloudUpload, CheckCircle2, ArrowRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  getTabletStorageSummary,
  subscribeTabletDb,
  type TabletStorageSummary,
} from '@/lib/tablet-db';

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<TabletStorageSummary>({
    cachedPassportCount: 0,
    pendingCloudUploads: 0,
    pendingJetsonAcks: 0,
    pendingJetsonImports: 0,
    totalPendingCourierItems: 0,
  });

  useEffect(() => {
    let active = true;
    const refresh = () => {
      getTabletStorageSummary()
        .then((res) => {
          if (active) setSummary(res);
        })
        .catch(() => undefined);
    };
    refresh();
    const unsub = subscribeTabletDb(refresh);
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const badgeCount = summary.totalPendingCourierItems;

  return (
    <div className="relative">
      {open && <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />}
      <Button
        variant="ghost"
        size="icon"
        aria-label="Sync and workshop notifications"
        onClick={() => setOpen((prev) => !prev)}
        className="relative rounded-full h-8 w-8 text-zinc-600 dark:text-zinc-400"
      >
        <Bell className="w-4 h-4" />
        {badgeCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-[#DC3545] text-white text-[10px] font-bold flex items-center justify-center">
            {badgeCount}
          </span>
        )}
      </Button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 rounded-xl shadow-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden z-50">
          <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
              Tablet Courier Queue
            </span>
            <span className="text-xs text-zinc-500">
              {summary.cachedPassportCount} cached passports
            </span>
          </div>

          <div className="p-3 space-y-2 text-xs">
            {badgeCount === 0 ? (
              <div className="flex items-center gap-2.5 p-2.5 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-900/60">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>No pending sync bundles on this tablet.</span>
              </div>
            ) : (
              <>
                {summary.pendingCloudUploads > 0 && (
                  <div className="flex items-start gap-2.5 p-2.5 rounded-lg bg-red-50/80 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50">
                    <CloudUpload className="w-4 h-4 text-[#DC3545] shrink-0 mt-0.5" />
                    <div>
                      <p className="font-medium text-zinc-900 dark:text-zinc-100">
                        {summary.pendingCloudUploads} workshop bundle(s) ready for Cloud
                      </p>
                      <p className="text-zinc-500 mt-0.5">
                        Connect to internet Wi-Fi to upload.
                      </p>
                    </div>
                  </div>
                )}
                {(summary.pendingJetsonAcks > 0 || summary.pendingJetsonImports > 0) && (
                  <div className="flex items-start gap-2.5 p-2.5 rounded-lg bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50">
                    <CloudUpload className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-medium text-zinc-900 dark:text-zinc-100">
                        {summary.pendingJetsonAcks} receipt(s) &amp; {summary.pendingJetsonImports}{' '}
                        cloud batch(es)
                      </p>
                      <p className="text-zinc-500 mt-0.5">
                        Reconnect to Jetson Wi-Fi to deliver.
                      </p>
                    </div>
                  </div>
                )}
              </>
            )}

            <Link
              to="/sync"
              onClick={() => setOpen(false)}
              className="flex items-center justify-between px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800/80 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 font-medium transition-colors"
            >
              <span>Open Tablet Sync Center</span>
              <ArrowRight className="w-3.5 h-3.5 text-[#DC3545]" />
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
