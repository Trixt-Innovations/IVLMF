import type { PhysicsPlausibilityOut } from '@/lib/types';

function formatCauseTag(
  cause: PhysicsPlausibilityOut['violations'][number]['likely_cause'],
): string {
  switch (cause) {
    case 'DATA_OR_GAUGE_ERROR':
      return 'Likely Typo / Gauge Issue';
    case 'MECHANICAL_FAULT':
      return 'Possible Valve Issue';
    case 'EITHER_DATA_OR_MECHANICAL':
      return 'Check Entry or Valve';
  }
}

export function PhysicsPlausibilityCard({
  physics,
}: {
  physics: PhysicsPlausibilityOut;
}) {
  const isImplausible = physics.status === 'IMPLAUSIBLE';
  const isSuspicious = physics.status === 'SUSPICIOUS';

  const borderClass = isImplausible
    ? 'border-[#DC3545]/70 bg-red-50/40 dark:bg-red-950/20'
    : isSuspicious
      ? 'border-amber-400/70 dark:border-amber-700/70 bg-amber-50/35 dark:bg-amber-950/15'
      : 'border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80';

  const badgeClass = isImplausible
    ? 'bg-[#DC3545]/15 text-[#DC3545] border-[#DC3545]/40'
    : isSuspicious
      ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/40'
      : 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/35';

  const statusLabel = isImplausible ? 'Not Plausible' : isSuspicious ? 'Warning' : 'Passed';
  const statusSymbol = isImplausible ? '!' : isSuspicious ? '▲' : '✓';

  return (
    <div className={`rounded-2xl border backdrop-blur-sm p-5 space-y-4 ${borderClass}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="text-sm font-semibold">Physics Check</h3>
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${badgeClass}`}
          >
            <span aria-hidden="true">{statusSymbol}</span>
            {statusLabel}
          </span>
        </div>

        {physics.validity_impact !== 'VALID' && (
          <span className="text-xs text-zinc-500">
            Prediction marked <span className="font-semibold">{physics.validity_impact}</span>
          </span>
        )}
      </div>

      <p className="text-xs text-zinc-600 dark:text-zinc-400">{physics.summary}</p>

      {physics.violations.length > 0 && (
        <ul className="space-y-2.5" role="list">
          {physics.violations.map((v) => {
            const isCrit = v.severity === 'CRITICAL';
            return (
              <li
                key={v.code}
                className={`rounded-xl border p-3.5 text-xs space-y-1 ${
                  isCrit
                    ? 'border-[#DC3545]/50 bg-white/85 dark:bg-zinc-950/75'
                    : 'border-amber-400/50 dark:border-amber-700/50 bg-white/85 dark:bg-zinc-950/75'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">{v.law}</span>
                  <span className="text-[11px] text-zinc-500 font-medium">
                    {formatCauseTag(v.likely_cause)}
                  </span>
                </div>
                <p className="text-zinc-800 dark:text-zinc-200">{v.message}</p>
                <p className="text-zinc-500 dark:text-zinc-400">{v.guidance}</p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
