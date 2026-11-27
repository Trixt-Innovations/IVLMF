import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { BenchTestPayload } from '@/lib/types';

interface DraftBackfillRow {
  id: string;
  testDate: string;
  setPressure: string;
  pop1: string;
  pop2: string;
  reseat: string;
  hgt1: string;
  hgt2: string;
  remarks: string;
}

function makeEmptyRow(defaultSetPressure: number | null): DraftBackfillRow {
  return {
    id: crypto.randomUUID(),
    testDate: '',
    setPressure: defaultSetPressure !== null ? String(defaultSetPressure) : '',
    pop1: '',
    pop2: '',
    reseat: '',
    hgt1: '',
    hgt2: '',
    remarks: 'OK',
  };
}

function parseNum(v: string): number | null {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function HistoricalBackfillForm({
  defaultSetPressure,
  submitting,
  onCancel,
  onSubmit,
}: {
  defaultSetPressure: number | null;
  submitting: boolean;
  onCancel?: () => void;
  onSubmit: (records: BenchTestPayload[]) => Promise<void>;
}) {
  const [rows, setRows] = useState<DraftBackfillRow[]>(() => [makeEmptyRow(defaultSetPressure)]);

  const updateRow = (id: string, patch: Partial<DraftBackfillRow>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeRow = (id: string) => {
    setRows((prev) => (prev.length > 1 ? prev.filter((r) => r.id !== id) : prev));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: BenchTestPayload[] = rows.map((r) => ({
      set_pressure: parseNum(r.setPressure),
      pop_1: parseNum(r.pop1),
      pop_2: parseNum(r.pop2),
      reseat_pressure: parseNum(r.reseat),
      hgt_1: parseNum(r.hgt1),
      hgt_2: parseNum(r.hgt2),
      remarks: r.remarks.trim() || null,
      test_date: r.testDate || null,
      data_origin: 'MANUAL',
    }));
    await onSubmit(payload);
  };

  const cellInput =
    'w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50';

  return (
    <form onSubmit={(e) => void handleSubmit(e)} method="POST" action="/backfill" className="space-y-6">
      <div className="space-y-4">
        {rows.map((row, idx) => (
          <div
            key={row.id}
            className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 p-4 space-y-3 bg-zinc-50/30 dark:bg-zinc-950/30"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-500">Record #{idx + 1}</span>
              {rows.length > 1 && (
                <button
                  type="button"
                  onClick={() => removeRow(row.id)}
                  className="text-xs text-zinc-500 hover:text-[#DC3545] cursor-pointer"
                >
                  Remove
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
              <div className="space-y-1">
                <label htmlFor={`bf-dt-${row.id}`} className="block text-[11px] text-zinc-500">
                  Date <span aria-hidden="true">*</span>
                </label>
                <input
                  id={`bf-dt-${row.id}`}
                  name={`date_${idx}`}
                  type="date"
                  required
                  value={row.testDate}
                  onChange={(e) => updateRow(row.id, { testDate: e.target.value })}
                  className={cellInput}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor={`bf-sp-${row.id}`} className="block text-[11px] text-zinc-500">
                  Set (bar) <span aria-hidden="true">*</span>
                </label>
                <input
                  id={`bf-sp-${row.id}`}
                  name={`set_${idx}`}
                  type="number"
                  step="any"
                  min="0.01"
                  required
                  value={row.setPressure}
                  onChange={(e) => updateRow(row.id, { setPressure: e.target.value })}
                  className={cellInput}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor={`bf-p1-${row.id}`} className="block text-[11px] text-zinc-500">
                  1st Pop
                </label>
                <input
                  id={`bf-p1-${row.id}`}
                  name={`pop1_${idx}`}
                  type="number"
                  step="any"
                  value={row.pop1}
                  onChange={(e) => updateRow(row.id, { pop1: e.target.value })}
                  className={cellInput}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor={`bf-p2-${row.id}`} className="block text-[11px] text-zinc-500">
                  2nd Pop
                </label>
                <input
                  id={`bf-p2-${row.id}`}
                  name={`pop2_${idx}`}
                  type="number"
                  step="any"
                  value={row.pop2}
                  onChange={(e) => updateRow(row.id, { pop2: e.target.value })}
                  className={cellInput}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor={`bf-rs-${row.id}`} className="block text-[11px] text-zinc-500">
                  Reseat
                </label>
                <input
                  id={`bf-rs-${row.id}`}
                  name={`reseat_${idx}`}
                  type="number"
                  step="any"
                  value={row.reseat}
                  onChange={(e) => updateRow(row.id, { reseat: e.target.value })}
                  className={cellInput}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor={`bf-h1-${row.id}`} className="block text-[11px] text-zinc-500">
                  H1 (mm)
                </label>
                <input
                  id={`bf-h1-${row.id}`}
                  name={`h1_${idx}`}
                  type="number"
                  step="any"
                  value={row.hgt1}
                  onChange={(e) => updateRow(row.id, { hgt1: e.target.value })}
                  className={cellInput}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor={`bf-h2-${row.id}`} className="block text-[11px] text-zinc-500">
                  H2 (mm)
                </label>
                <input
                  id={`bf-h2-${row.id}`}
                  name={`h2_${idx}`}
                  type="number"
                  step="any"
                  value={row.hgt2}
                  onChange={(e) => updateRow(row.id, { hgt2: e.target.value })}
                  className={cellInput}
                />
              </div>
            </div>

            <div className="max-w-xs space-y-1">
              <label htmlFor={`bf-rm-${row.id}`} className="block text-[11px] text-zinc-500">
                Remark
              </label>
              <input
                id={`bf-rm-${row.id}`}
                name={`remark_${idx}`}
                type="text"
                value={row.remarks}
                onChange={(e) => updateRow(row.id, { remarks: e.target.value })}
                className={cellInput}
              />
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRows((prev) => [...prev, makeEmptyRow(defaultSetPressure)])}
        >
          + Add Historical Visit
        </Button>

        <div className="flex items-center gap-2.5">
          {onCancel && (
            <Button type="button" variant="ghost" onClick={onCancel}>
              Back
            </Button>
          )}
          <Button type="submit" disabled={submitting}>
            {submitting ? 'Processing...' : `Save & Infer (${rows.length})`}
          </Button>
        </div>
      </div>
    </form>
  );
}
