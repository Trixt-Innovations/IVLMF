import { Info } from 'lucide-react';
import { Tooltip } from '@/components/ui/tooltip';

interface RulValidityProps {
  validity: string;
}

const VALIDITY_ITEMS = [
  {
    key: 'VALID',
    label: 'VALID',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    desc: 'Multi-visit history available and all physics checks passed.',
  },
  {
    key: 'PROVISIONAL',
    label: 'PROVISIONAL',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    desc: 'Cold-start (Visit #1 with no prior history) or a minor physics warning — double-check readings.',
  },
  {
    key: 'INVALID',
    label: 'INVALID',
    badgeClass: 'bg-[#DC3545]/15 text-[#DC3545]',
    desc: 'Critical physics contradiction detected (e.g. reseat >= pop or impossible screw/pop mismatch).',
  },
] as const;

export function RulValidityContent({ validity }: RulValidityProps) {
  const normalized = validity.toUpperCase();

  return (
    <div className="space-y-2.5">
      <div className="text-[11px] font-semibold text-zinc-900 dark:text-zinc-100">
        RUL Validity Badges
      </div>
      <ul className="space-y-2 text-[11px]" role="list">
        {VALIDITY_ITEMS.map((item) => {
          const isCurrent = item.key === normalized;
          return (
            <li
              key={item.key}
              className={`rounded-lg p-2 space-y-0.5 ${
                isCurrent
                  ? 'bg-zinc-100/90 dark:bg-zinc-800/80 ring-1 ring-zinc-300 dark:ring-zinc-600'
                  : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`font-semibold px-1.5 py-0.5 rounded ${item.badgeClass}`}>
                  {item.label}
                </span>
                {isCurrent && (
                  <span className="text-[10px] font-medium text-zinc-500">Current</span>
                )}
              </div>
              <p className="text-zinc-600 dark:text-zinc-400 leading-snug">{item.desc}</p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function RulValidityTooltip({ validity }: RulValidityProps) {
  const normalized = validity.toUpperCase();
  const textClass =
    normalized === 'INVALID'
      ? 'font-semibold text-[#DC3545]'
      : normalized === 'PROVISIONAL'
        ? 'font-medium text-amber-600 dark:text-amber-400'
        : 'font-medium text-emerald-700 dark:text-emerald-400';

  return (
    <Tooltip content={<RulValidityContent validity={validity} />} className="inline-flex">
      <span
        className={`inline-flex items-center gap-1 cursor-pointer underline decoration-dotted underline-offset-2 ${textClass}`}
      >
        <span>{validity}</span>
        <Info className="w-3 h-3 opacity-75" aria-hidden="true" />
      </span>
    </Tooltip>
  );
}
