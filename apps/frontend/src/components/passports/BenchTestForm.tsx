import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { BenchTestPayload } from '@/lib/types';

interface BenchTestFormProps {
  defaultSetPressure: number | null;
  submitLabel?: string;
  submitting?: boolean;
  onCancel?: () => void;
  onSubmit: (payload: BenchTestPayload) => Promise<void>;
}

function toOptionalNumber(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function BenchTestForm({
  defaultSetPressure,
  submitLabel = 'Run Inference',
  submitting = false,
  onCancel,
  onSubmit,
}: BenchTestFormProps) {
  const baseId = useId();
  const todayStr = new Date().toISOString().slice(0, 10);

  const [setPressure, setSetPressure] = useState(
    defaultSetPressure !== null ? String(defaultSetPressure) : '',
  );
  const [pop1, setPop1] = useState('');
  const [pop2, setPop2] = useState('');
  const [reseat, setReseat] = useState('');
  const [hgt1, setHgt1] = useState('');
  const [hgt2, setHgt2] = useState('');
  const [testDate, setTestDate] = useState(todayStr);
  const [remarks, setRemarks] = useState('OK');
  const [pop1Fail, setPop1Fail] = useState(false);
  const [pop2Fail, setPop2Fail] = useState(false);
  const [hgt2Fail, setHgt2Fail] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSubmit({
      set_pressure: toOptionalNumber(setPressure),
      pop_1: toOptionalNumber(pop1),
      pop_2: toOptionalNumber(pop2),
      reseat_pressure: toOptionalNumber(reseat),
      hgt_1: toOptionalNumber(hgt1),
      hgt_2: toOptionalNumber(hgt2),
      pop_1_text_fail_flag: pop1Fail,
      pop_2_text_fail_flag: pop2Fail,
      hgt_2_text_fail_flag: hgt2Fail,
      remarks: remarks.trim() || null,
      test_date: testDate || null,
      data_origin: 'MANUAL',
    });
  };

  const inputClass =
    'w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50';

  return (
    <form onSubmit={(e) => void handleSubmit(e)} method="POST" action="/tests" className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
        <div className="space-y-1.5">
          <label htmlFor={`${baseId}-set`} className="block text-xs font-medium text-zinc-500">
            Set Pressure (bar) <span aria-hidden="true">*</span>
          </label>
          <input
            id={`${baseId}-set`}
            name="set_pressure"
            type="number"
            step="any"
            min="0.01"
            required
            value={setPressure}
            onChange={(e) => setSetPressure(e.target.value)}
            className={inputClass}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`${baseId}-p1`} className="block text-xs font-medium text-zinc-500">
            1st Pop (bar)
          </label>
          <input
            id={`${baseId}-p1`}
            name="pop_1"
            type="number"
            step="any"
            value={pop1}
            onChange={(e) => setPop1(e.target.value)}
            className={inputClass}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`${baseId}-p2`} className="block text-xs font-medium text-zinc-500">
            2nd Pop (bar)
          </label>
          <input
            id={`${baseId}-p2`}
            name="pop_2"
            type="number"
            step="any"
            value={pop2}
            onChange={(e) => setPop2(e.target.value)}
            className={inputClass}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`${baseId}-rs`} className="block text-xs font-medium text-zinc-500">
            Reseat (bar)
          </label>
          <input
            id={`${baseId}-rs`}
            name="reseat_pressure"
            type="number"
            step="any"
            value={reseat}
            onChange={(e) => setReseat(e.target.value)}
            className={inputClass}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`${baseId}-h1`} className="block text-xs font-medium text-zinc-500">
            1st Height (mm)
          </label>
          <input
            id={`${baseId}-h1`}
            name="hgt_1"
            type="number"
            step="any"
            value={hgt1}
            onChange={(e) => setHgt1(e.target.value)}
            className={inputClass}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`${baseId}-h2`} className="block text-xs font-medium text-zinc-500">
            2nd Height (mm)
          </label>
          <input
            id={`${baseId}-h2`}
            name="hgt_2"
            type="number"
            step="any"
            value={hgt2}
            onChange={(e) => setHgt2(e.target.value)}
            className={inputClass}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`${baseId}-dt`} className="block text-xs font-medium text-zinc-500">
            Test Date
          </label>
          <input
            id={`${baseId}-dt`}
            name="test_date"
            type="date"
            value={testDate}
            onChange={(e) => setTestDate(e.target.value)}
            className={inputClass}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`${baseId}-rmk`} className="block text-xs font-medium text-zinc-500">
            Status / Remark
          </label>
          <input
            id={`${baseId}-rmk`}
            name="remarks"
            type="text"
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
            placeholder="OK, SERVICED, or FAILED"
            className={inputClass}
          />
        </div>
      </div>

      <fieldset className="flex flex-wrap items-center gap-5 text-xs text-zinc-600 dark:text-zinc-400">
        <legend className="sr-only">Bench test failure flags</legend>
        <span className="inline-flex items-center gap-2">
          <input
            id={`${baseId}-f1`}
            name="pop_1_text_fail_flag"
            type="checkbox"
            checked={pop1Fail}
            onChange={(e) => setPop1Fail(e.target.checked)}
            className="h-4 w-4 rounded"
          />
          <label htmlFor={`${baseId}-f1`} className="cursor-pointer">
            1st Pop Failed to Lift
          </label>
        </span>

        <span className="inline-flex items-center gap-2">
          <input
            id={`${baseId}-f2`}
            name="pop_2_text_fail_flag"
            type="checkbox"
            checked={pop2Fail}
            onChange={(e) => setPop2Fail(e.target.checked)}
            className="h-4 w-4 rounded"
          />
          <label htmlFor={`${baseId}-f2`} className="cursor-pointer">
            2nd Pop Unstable / Failed
          </label>
        </span>

        <span className="inline-flex items-center gap-2">
          <input
            id={`${baseId}-fh2`}
            name="hgt_2_text_fail_flag"
            type="checkbox"
            checked={hgt2Fail}
            onChange={(e) => setHgt2Fail(e.target.checked)}
            className="h-4 w-4 rounded"
          />
          <label htmlFor={`${baseId}-fh2`} className="cursor-pointer">
            2nd Height Seized / Failed
          </label>
        </span>
      </fieldset>

      <div className="flex justify-end gap-2.5">
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" disabled={submitting}>
          {submitting ? 'Running AI...' : submitLabel}
        </Button>
      </div>
    </form>
  );
}
