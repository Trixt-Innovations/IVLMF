import { Info } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { BenchTestForm } from '@/components/passports/BenchTestForm';
import { PhysicsPlausibilityCard } from '@/components/passports/PhysicsPlausibilityCard';
import { RulValidityContent } from '@/components/passports/RulValidityTooltip';
import { ValveCrossSectionTwin } from '@/components/twin/ValveCrossSectionTwin';
import { Tooltip } from '@/components/ui/tooltip';
import { previewStatelessInference } from '@/lib/api';
import { evaluateBenchPhysicsClient } from '@/lib/physics';
import type { BenchTestPayload, InferenceResultOut } from '@/lib/types';

export function TestSessionsPage({ jetsonReachable }: { jetsonReachable: boolean }) {
  const baseId = useId();
  const [manufacturer, setManufacturer] = useState('Anderson Greenwood');
  const [valveSize, setValveSize] = useState('2J3');
  const [sizeTouched, setSizeTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [lastPayload, setLastPayload] = useState<BenchTestPayload | null>(null);
  const [preview, setPreview] = useState<InferenceResultOut | null>(null);

  const sizeFlag = sizeTouched
    ? evaluateBenchPhysicsClient({ setPressure: null, valveSize }).flaggedFields.valve_size
    : null;

  const handlePreview = async (payload: BenchTestPayload) => {
    if (!payload.set_pressure) {
      toast.error('Set pressure is required');
      return;
    }
    setSizeTouched(true);
    setSubmitting(true);
    try {
      const res = await previewStatelessInference({
        ...payload,
        set_pressure: payload.set_pressure,
        manufacturer: manufacturer.trim() || null,
        valve_size: valveSize.trim() || null,
      });
      setLastPayload(payload);
      setPreview(res);
      if (res.physics?.status === 'IMPLAUSIBLE') {
        toast.warning('Physics plausibility violation detected — marked INVALID');
      } else if (res.physics?.status === 'SUSPICIOUS') {
        toast.warning('Physics warning flagged — marked PROVISIONAL');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Preview failed');
    } finally {
      setSubmitting(false);
    }
  };

  const resolvedPhysics =
    preview && lastPayload
      ? (preview.physics ??
        evaluateBenchPhysicsClient({
          setPressure: lastPayload.set_pressure ?? null,
          pop1: lastPayload.pop_1 ?? null,
          pop2: lastPayload.pop_2 ?? null,
          reseatPressure: lastPayload.reseat_pressure ?? null,
          hgt1: lastPayload.hgt_1 ?? null,
          hgt2: lastPayload.hgt_2 ?? null,
          pop1FailFlag: lastPayload.pop_1_text_fail_flag ?? false,
          valveSize,
        }).summary)
      : null;

  return (
    <div className="max-w-5xl w-full mx-auto px-6 md:px-10 py-10 space-y-10">
      <h1 className="text-2xl font-semibold tracking-tight">Bench Test Preview</h1>

      <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor={`${baseId}-mk`} className="block text-xs font-medium text-zinc-500">
              Manufacturer
            </label>
            <input
              id={`${baseId}-mk`}
              name="manufacturer"
              type="text"
              value={manufacturer}
              onChange={(e) => setManufacturer(e.target.value)}
              className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor={`${baseId}-sz`} className="block text-xs font-medium text-zinc-500">
              Size / Orifice
            </label>
            <input
              id={`${baseId}-sz`}
              name="valve_size"
              type="text"
              autoCorrect="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-invalid={sizeFlag === 'CRITICAL' ? 'true' : 'false'}
              value={valveSize}
              onChange={(e) => setValveSize(e.target.value)}
              onBlur={() => setSizeTouched(true)}
              className={`w-full rounded-xl border px-3.5 py-2 text-sm focus:outline-none focus:ring-2 ${
                sizeFlag === 'CRITICAL'
                  ? 'border-[#DC3545] bg-red-50/50 dark:bg-red-950/20 focus:ring-[#DC3545]/50'
                  : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 focus:ring-[#DC3545]/50'
              }`}
            />
          </div>
        </div>

        <BenchTestForm
          defaultSetPressure={35}
          valveSize={sizeTouched ? valveSize : null}
          submitLabel={jetsonReachable ? 'Preview AI Result' : 'Jetson Offline'}
          submitting={submitting || !jetsonReachable}
          onSubmit={handlePreview}
        />
      </div>

      {submitting ? (
        <div
          role="status"
          aria-label="Running Edge AI inference preview"
          aria-busy="true"
          className="space-y-8 animate-pulse"
        >
          <div className="h-[460px] rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 p-6 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <div className="h-4 w-40 rounded bg-zinc-200 dark:bg-zinc-800" />
              <div className="h-4 w-24 rounded bg-zinc-200/70 dark:bg-zinc-800/70" />
            </div>
            <div className="my-auto mx-auto h-64 w-44 rounded-2xl bg-zinc-200/60 dark:bg-zinc-800/60" />
            <div className="h-3 w-52 rounded bg-zinc-200/70 dark:bg-zinc-800/70" />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 p-6 space-y-3"
              >
                <div className="h-3 w-24 rounded bg-zinc-200/80 dark:bg-zinc-800" />
                <div className="h-8 w-28 rounded-lg bg-zinc-200 dark:bg-zinc-800" />
                <div className="h-3 w-40 rounded bg-zinc-100 dark:bg-zinc-800/70" />
              </div>
            ))}
          </div>
        </div>
      ) : (
        preview &&
        lastPayload && (
          <div className="space-y-8">
            <ValveCrossSectionTwin
              telemetry={{
                setPressure: lastPayload.set_pressure ?? null,
                pop1: lastPayload.pop_1 ?? null,
                pop2: lastPayload.pop_2 ?? null,
                reseatPressure: lastPayload.reseat_pressure ?? null,
                hgt1: lastPayload.hgt_1 ?? null,
                hgt2: lastPayload.hgt_2 ?? null,
                inServiceCreepMm:
                  typeof preview.engineered_features.in_service_height_creep_mm === 'number'
                    ? preview.engineered_features.in_service_height_creep_mm
                    : null,
                healthScore: preview.fused_health_index,
                predictedCondition: preview.predicted_condition,
              }}
            />

            <div className="ivlmf-contain-card grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-2">
                <span className="text-xs font-medium text-zinc-500">Fused Health</span>
                <div className="text-3xl font-semibold">
                  {(preview.fused_health_index * 100).toFixed(1)}%
                </div>
                <p className="text-xs text-zinc-500">
                  ONNX {(preview.health_index_onnx * 100).toFixed(1)}% · GBDT{' '}
                  {(preview.health_index_gbdt * 100).toFixed(1)}%
                </p>
              </div>

              <Tooltip
                content={
                  <RulValidityContent validity={preview.rul?.validity_status ?? 'PROVISIONAL'} />
                }
                className="block h-full"
              >
                <div className="h-full rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 hover:border-zinc-300 dark:hover:border-zinc-700 backdrop-blur-sm p-6 space-y-2 cursor-pointer transition-colors">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-zinc-500">Remaining Useful Life</span>
                    <Info className="w-3.5 h-3.5 text-zinc-400" aria-hidden="true" />
                  </div>
                  <div
                    className={`text-3xl font-semibold ${
                      (preview.rul?.predicted_rul_days ?? 0) === 0
                        ? 'text-[#DC3545]'
                        : 'text-zinc-900 dark:text-zinc-100'
                    }`}
                  >
                    {preview.rul?.predicted_rul_days ?? 0}d{' '}
                    <span className="text-sm font-normal text-zinc-500">
                      (~{preview.rul?.predicted_rul_months ?? 0} mo)
                    </span>
                  </div>
                  <p className="text-xs text-zinc-500">
                    {preview.rul ? (
                      <>
                        {preview.rul.confidence_level.toFixed(0)}% CI:{' '}
                        {preview.rul.lower_bound_days}–{preview.rul.upper_bound_days}d ·{' '}
                        <span
                          className={
                            preview.rul.validity_status === 'INVALID'
                              ? 'font-semibold text-[#DC3545]'
                              : preview.rul.validity_status === 'PROVISIONAL'
                                ? 'font-medium text-amber-600 dark:text-amber-400'
                                : 'font-medium text-emerald-700 dark:text-emerald-400'
                          }
                        >
                          {preview.rul.validity_status}
                        </span>
                      </>
                    ) : (
                      'Provisional RUL'
                    )}
                  </p>
                </div>
              </Tooltip>

              <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-2">
                <span className="text-xs font-medium text-zinc-500">Condition</span>
                <div className="text-2xl font-semibold">
                  {preview.predicted_condition.replaceAll('_', ' ')}
                </div>
                <p className="text-xs text-zinc-500">
                  {(preview.condition_confidence * 100).toFixed(0)}% confidence ·{' '}
                  {preview.inference_latency_ms} ms
                </p>
              </div>

              <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-2">
                <span className="text-xs font-medium text-zinc-500">Action</span>
                <div className="text-lg font-semibold">
                  {preview.recommendation.recommended_action.replaceAll('_', ' ')}
                </div>
                <p className="text-xs text-zinc-500">
                  Next-visit risk {(preview.next_visit_failure_prob * 100).toFixed(1)}%
                </p>
              </div>
            </div>

            {resolvedPhysics && <PhysicsPlausibilityCard physics={resolvedPhysics} />}

            <div className="ivlmf-deferred-section rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Technical Justification</h2>
                <span className="text-xs text-zinc-500">
                  Priority: {preview.recommendation.risk_priority} · Due in{' '}
                  {preview.recommendation.due_in_days}d
                </span>
              </div>
              <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                {preview.recommendation.technical_justification}
              </p>
            </div>
          </div>
        )
      )}
    </div>
  );
}
