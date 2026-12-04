import { useId, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { evaluateBenchPhysicsClient } from '@/lib/physics';
import type { BenchTestPayload } from '@/lib/types';

interface BenchTestFormProps {
  defaultSetPressure: number | null;
  valveSize?: string | null;
  orificeDesignation?: string | null;
  prevHgt2?: number | null;
  submitLabel?: string;
  submitting?: boolean;
  onCancel?: () => void;
  onSubmit: (payload: BenchTestPayload) => Promise<void>;
}

type FieldKey =
  | 'set_pressure'
  | 'pop_1'
  | 'pop_2'
  | 'reseat_pressure'
  | 'hgt_1'
  | 'hgt_2'
  | 'pop_1_fail';

function toOptionalNumber(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function BenchTestForm({
  defaultSetPressure,
  valveSize = null,
  orificeDesignation = null,
  prevHgt2 = null,
  submitLabel = 'Run Inference',
  submitting = false,
  onCancel,
  onSubmit,
}: BenchTestFormProps) {
  const baseId = useId();
  const physicsAlertId = `${baseId}-physics-alert`;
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

  // Defer live physics warnings on a field until the operator blurs it (or submits),
  // then re-evaluate immediately on input so fixing a value clears the warning right away.
  const [touched, setTouched] = useState<Record<FieldKey, boolean>>({
    set_pressure: defaultSetPressure !== null,
    pop_1: false,
    pop_2: false,
    reseat_pressure: false,
    hgt_1: false,
    hgt_2: false,
    pop_1_fail: false,
  });

  const markTouched = (key: FieldKey) => {
    setTouched((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const livePhysics = useMemo(
    () =>
      evaluateBenchPhysicsClient({
        setPressure: touched.set_pressure ? toOptionalNumber(setPressure) : defaultSetPressure,
        pop1: touched.pop_1 ? toOptionalNumber(pop1) : null,
        pop2: touched.pop_2 ? toOptionalNumber(pop2) : null,
        reseatPressure: touched.reseat_pressure ? toOptionalNumber(reseat) : null,
        hgt1: touched.hgt_1 ? toOptionalNumber(hgt1) : null,
        hgt2: touched.hgt_2 ? toOptionalNumber(hgt2) : null,
        pop1FailFlag: touched.pop_1_fail ? pop1Fail : false,
        valveSize,
        orificeDesignation,
        prevHgt2,
      }),
    [
      touched,
      setPressure,
      defaultSetPressure,
      pop1,
      pop2,
      reseat,
      hgt1,
      hgt2,
      pop1Fail,
      valveSize,
      orificeDesignation,
      prevHgt2,
    ],
  );

  const hasPhysicsAlert = livePhysics.summary.violations.length > 0;
  const isImplausible = livePhysics.summary.status === 'IMPLAUSIBLE';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched({
      set_pressure: true,
      pop_1: true,
      pop_2: true,
      reseat_pressure: true,
      hgt_1: true,
      hgt_2: true,
      pop_1_fail: true,
    });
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

  const fieldInputClass = (
    flag: 'CRITICAL' | 'WARNING' | null,
  ) => {
    const base =
      'w-full rounded-xl border bg-zinc-50/70 dark:bg-zinc-950/70 px-3.5 py-2 text-sm focus:outline-none focus:ring-2';
    if (flag === 'CRITICAL') {
      return `${base} border-[#DC3545] bg-red-50/50 dark:bg-red-950/20 focus:ring-[#DC3545]/50`;
    }
    if (flag === 'WARNING') {
      return `${base} border-amber-500 bg-amber-50/40 dark:bg-amber-950/20 focus:ring-amber-500/50`;
    }
    return `${base} border-zinc-200 dark:border-zinc-800 focus:ring-[#DC3545]/50`;
  };

  const fFlags = livePhysics.flaggedFields;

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
            aria-invalid={fFlags.set_pressure === 'CRITICAL' ? 'true' : 'false'}
            aria-describedby={fFlags.set_pressure && hasPhysicsAlert ? physicsAlertId : undefined}
            value={setPressure}
            onChange={(e) => setSetPressure(e.target.value)}
            onBlur={() => markTouched('set_pressure')}
            className={fieldInputClass(fFlags.set_pressure)}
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
            aria-invalid={fFlags.pop_1 === 'CRITICAL' ? 'true' : 'false'}
            aria-describedby={fFlags.pop_1 && hasPhysicsAlert ? physicsAlertId : undefined}
            value={pop1}
            onChange={(e) => setPop1(e.target.value)}
            onBlur={() => markTouched('pop_1')}
            className={fieldInputClass(fFlags.pop_1)}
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
            aria-invalid={fFlags.pop_2 === 'CRITICAL' ? 'true' : 'false'}
            aria-describedby={fFlags.pop_2 && hasPhysicsAlert ? physicsAlertId : undefined}
            value={pop2}
            onChange={(e) => setPop2(e.target.value)}
            onBlur={() => markTouched('pop_2')}
            className={fieldInputClass(fFlags.pop_2)}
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
            aria-invalid={fFlags.reseat_pressure === 'CRITICAL' ? 'true' : 'false'}
            aria-describedby={
              fFlags.reseat_pressure && hasPhysicsAlert ? physicsAlertId : undefined
            }
            value={reseat}
            onChange={(e) => setReseat(e.target.value)}
            onBlur={() => markTouched('reseat_pressure')}
            className={fieldInputClass(fFlags.reseat_pressure)}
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
            aria-invalid={fFlags.hgt_1 === 'CRITICAL' ? 'true' : 'false'}
            aria-describedby={fFlags.hgt_1 && hasPhysicsAlert ? physicsAlertId : undefined}
            value={hgt1}
            onChange={(e) => setHgt1(e.target.value)}
            onBlur={() => markTouched('hgt_1')}
            className={fieldInputClass(fFlags.hgt_1)}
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
            aria-invalid={fFlags.hgt_2 === 'CRITICAL' ? 'true' : 'false'}
            aria-describedby={fFlags.hgt_2 && hasPhysicsAlert ? physicsAlertId : undefined}
            value={hgt2}
            onChange={(e) => setHgt2(e.target.value)}
            onBlur={() => markTouched('hgt_2')}
            className={fieldInputClass(fFlags.hgt_2)}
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
            className={fieldInputClass(null)}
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
            className={fieldInputClass(null)}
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
            onChange={(e) => {
              setPop1Fail(e.target.checked);
              markTouched('pop_1_fail');
            }}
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

      {/* Polite live region announcing physics issues after field blur */}
      <div role="status" aria-live="polite">
        {hasPhysicsAlert && (
          <div
            id={physicsAlertId}
            className={`rounded-xl border p-4 text-xs space-y-2 ${
              isImplausible
                ? 'border-[#DC3545]/60 bg-red-50/60 dark:bg-red-950/25'
                : 'border-amber-400/70 dark:border-amber-700/60 bg-amber-50/50 dark:bg-amber-950/20'
            }`}
          >
            <div className="font-semibold text-zinc-900 dark:text-zinc-100">
              {isImplausible
                ? 'Physics Check: Readings look implausible (prediction will be marked INVALID)'
                : 'Physics Check: Please double-check these readings'}
            </div>

            <ul className="space-y-1.5" role="list">
              {livePhysics.summary.violations.map((v) => (
                <li key={v.code} className="text-zinc-700 dark:text-zinc-300">
                  <span className="font-semibold">{v.law}:</span> {v.message}{' '}
                  <span className="text-zinc-500 dark:text-zinc-400">{v.guidance}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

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
