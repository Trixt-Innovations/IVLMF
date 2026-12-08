import { Check, Compass, Minimize2, Smartphone, Wifi } from 'lucide-react';
import { useId, useRef, useState } from 'react';

interface FloatingSyncGuideProps {
  jetsonReachable: boolean;
  browserOnline: boolean;
  readyUploadsCount: number;
  pendingDeliveriesCount: number;
}

export function FloatingSyncGuide({
  jetsonReachable,
  browserOnline,
  readyUploadsCount,
  pendingDeliveriesCount,
}: FloatingSyncGuideProps) {
  const titleId = useId();
  const [expanded, setExpanded] = useState(true);
  const launcherRef = useRef<HTMLButtonElement | null>(null);
  const minimizeRef = useRef<HTMLButtonElement | null>(null);

  const activeStep: 1 | 2 | 3 =
    readyUploadsCount > 0 ? 2 : pendingDeliveriesCount > 0 ? 3 : 1;

  const handleMinimize = () => {
    setExpanded(false);
    window.requestAnimationFrame(() => launcherRef.current?.focus());
  };

  const handleExpand = () => {
    setExpanded(true);
    window.requestAnimationFrame(() => minimizeRef.current?.focus());
  };

  const steps = [
    {
      step: 1 as const,
      title: 'Pull on IVLMF Hotspot',
      detail: 'Stay connected to IVLMF-Workshop Wi-Fi to pull unsynced passports from Jetson.',
      icon: Wifi,
      done: activeStep > 1,
    },
    {
      step: 2 as const,
      title: 'Disconnect Hotspot · Use Mobile Data',
      detail:
        'Disconnect from the IVLMF hotspot and switch to your tablet’s mobile data (or internet Wi-Fi) to pull latest cloud IDs and upload.',
      icon: Smartphone,
      done: activeStep === 3,
    },
    {
      step: 3 as const,
      title: 'Reconnect to IVLMF for Receipt',
      detail:
        'Connect back to the IVLMF-Workshop hotspot, then tap Confirm on Jetson to deliver the cloud receipt and any updated IDs.',
      icon: Wifi,
      done: false,
    },
  ];

  if (!expanded) {
    return (
      <div className="fixed bottom-20 right-4 lg:bottom-6 lg:right-6 z-40">
        <button
          ref={launcherRef}
          type="button"
          onClick={handleExpand}
          aria-expanded={false}
          className="inline-flex items-center gap-2 rounded-full border border-zinc-200 dark:border-zinc-700 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md px-3.5 py-2 text-xs font-semibold text-zinc-800 dark:text-zinc-100 shadow-lg hover:border-[#DC3545]/60 transition-colors cursor-pointer"
        >
          <Compass aria-hidden="true" className="w-4 h-4 text-[#DC3545]" />
          <span>Sync Guide</span>
          <span className="rounded-full bg-[#DC3545]/10 text-[#DC3545] px-1.5 py-0.5 text-[10px] font-semibold">
            Step {activeStep}/3
          </span>
        </button>
      </div>
    );
  }

  return (
    <aside
      role="region"
      aria-labelledby={titleId}
      className="fixed bottom-20 right-4 lg:bottom-6 lg:right-6 z-40 w-[min(calc(100vw-2rem),21rem)] max-h-[65dvh] overflow-y-auto rounded-2xl border border-zinc-200 dark:border-zinc-700/80 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md shadow-2xl p-4 space-y-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#DC3545]/10 text-[#DC3545]">
            <Compass aria-hidden="true" className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h2 id={titleId} className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              Tablet Network Guide
            </h2>
            <p className="text-[11px] text-zinc-500">
              {jetsonReachable
                ? 'On IVLMF Hotspot'
                : browserOnline
                  ? 'On Mobile Data / Internet'
                  : 'Offline'}
            </p>
          </div>
        </div>
        <button
          ref={minimizeRef}
          type="button"
          onClick={handleMinimize}
          aria-label="Minimize sync guide"
          className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
        >
          <Minimize2 aria-hidden="true" className="w-3.5 h-3.5" />
        </button>
      </div>

      <ol className="space-y-2">
        {steps.map(({ step, title, detail, icon: Icon, done }) => {
          const isCurrent = step === activeStep;
          return (
            <li
              key={step}
              aria-current={isCurrent ? 'step' : undefined}
              className={`rounded-xl border p-2.5 text-xs transition-colors ${
                isCurrent
                  ? 'border-[#DC3545]/50 bg-red-50/70 dark:bg-red-950/30'
                  : done
                    ? 'border-emerald-200/70 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20'
                    : 'border-zinc-200/70 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/40 opacity-80'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-zinc-100">
                  {done ? (
                    <Check aria-hidden="true" className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <Icon
                      aria-hidden="true"
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isCurrent ? 'text-[#DC3545]' : 'text-zinc-500'
                      }`}
                    />
                  )}
                  <span>
                    {step}. {title}
                  </span>
                </span>
                {isCurrent && (
                  <span className="shrink-0 rounded-full bg-[#DC3545] px-1.5 py-0.5 text-[10px] font-semibold text-white">
                    Now
                  </span>
                )}
                {done && (
                  <span className="shrink-0 rounded-full bg-emerald-100 dark:bg-emerald-950/80 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                    Done
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                {detail}
              </p>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}
