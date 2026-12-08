import { Info } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { BenchTestForm } from '@/components/passports/BenchTestForm';
import { CreatePassportDialog } from '@/components/passports/CreatePassportDialog';
import { HistoricalBackfillForm } from '@/components/passports/HistoricalBackfillForm';
import { PassportQrCode } from '@/components/passports/PassportQrCode';
import { PhysicsPlausibilityCard } from '@/components/passports/PhysicsPlausibilityCard';
import { QrScannerDialog } from '@/components/passports/QrScannerDialog';
import { RulValidityContent } from '@/components/passports/RulValidityTooltip';
import { ValveCrossSectionTwin } from '@/components/twin/ValveCrossSectionTwin';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import {
  backfillHistoryOnJetson,
  fetchValves,
  lookupPassportOnJetson,
  submitBenchTestOnJetson,
  updateRecommendationDecisionOnJetson,
} from '@/lib/api';
import { evaluateBenchPhysicsClient, parseValveSizeClient } from '@/lib/physics';
import { lookupOfflinePassport } from '@/lib/tablet-db';
import type {
  BenchTestPayload,
  PassportDetailResponse,
  PhysicsPlausibilityOut,
  PredictionOut,
  ValveListItem,
} from '@/lib/types';

function pickVisitPrediction(
  predictions: PredictionOut[],
  visitId: string | undefined,
  type: string,
): PredictionOut | undefined {
  if (visitId) {
    const match = predictions.find(
      (p) =>
        p.prediction_type === type &&
        p.input_data_reference &&
        (p.input_data_reference as { visit_id?: string }).visit_id === visitId,
    );
    if (match) return match;
  }
  return predictions.find((p) => p.prediction_type === type);
}

function pickVisitPrimaryHealthPred(
  predictions: PredictionOut[],
  visitId: string | undefined,
): PredictionOut | undefined {
  if (visitId) {
    const match = predictions.find(
      (p) =>
        p.prediction_type === 'health_index' &&
        p.input_data_reference &&
        (p.input_data_reference as { visit_id?: string }).visit_id === visitId &&
        'fused_health_index' in p.input_data_reference,
    );
    if (match) return match;
  }
  return (
    predictions.find(
      (p) =>
        p.prediction_type === 'health_index' &&
        p.input_data_reference &&
        'fused_health_index' in p.input_data_reference,
    ) ?? predictions.find((p) => p.prediction_type === 'health_index')
  );
}

function fmtNum(val: unknown, digits = 2, suffix = ''): string {
  if (typeof val !== 'number' || Number.isNaN(val)) return '—';
  return `${val.toFixed(digits)}${suffix}`;
}

export function PassportsPage({ jetsonReachable }: { jetsonReachable: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const searchInputId = useId();
  const tableCaptionId = useId();
  const recCommentId = useId();

  const [query, setQuery] = useState(() => searchParams.get('code') ?? '');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [decisionComment, setDecisionComment] = useState('');

  const [activePassport, setActivePassport] = useState<PassportDetailResponse | null>(null);
  const [selectedVisitId, setSelectedVisitId] = useState<string | null>(null);
  const [offlineSource, setOfflineSource] = useState(false);
  const [directoryValves, setDirectoryValves] = useState<ValveListItem[]>([]);
  const [valvesLoading, setValvesLoading] = useState(false);
  const [valvesPage, setValvesPage] = useState(0);
  const [hasNextValvesPage, setHasNextValvesPage] = useState(false);

  const VALVES_PAGE_SIZE = 12;

  const [emptyFlowMode, setEmptyFlowMode] = useState<'choose' | 'backfill' | 'new-test'>('choose');
  const [showFollowUpForm, setShowFollowUpForm] = useState(false);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const loadPassport = useCallback(
    async (code: string) => {
      const clean = code.trim();
      if (!clean) return;
      const wantsAddTest = searchParams.get('addTest') === '1';
      setLoading(true);
      try {
        const detail = await lookupPassportOnJetson(clean);
        setActivePassport(detail);
        setSelectedVisitId(
          detail.visits.length > 0 ? detail.visits[detail.visits.length - 1].visit_id : null,
        );
        setDecisionComment(detail.recommendations[0]?.decision_comments ?? '');
        setOfflineSource(false);
        setEmptyFlowMode(wantsAddTest && !detail.has_history ? 'new-test' : 'choose');
        setShowFollowUpForm(wantsAddTest && detail.has_history);
        setSearchParams({ code: detail.passport.passport_number ?? detail.valve.valve_tag });
      } catch {
        const cached = await lookupOfflinePassport(clean);
        if (cached) {
          setActivePassport(cached.detail);
          setSelectedVisitId(
            cached.detail.visits.length > 0
              ? cached.detail.visits[cached.detail.visits.length - 1].visit_id
              : null,
          );
          setDecisionComment(cached.detail.recommendations[0]?.decision_comments ?? '');
          setOfflineSource(true);
          setEmptyFlowMode('choose');
          setShowFollowUpForm(false);
          toast.info('Loaded from offline tablet cache');
        } else {
          toast.error(`Passport '${clean}' not found`);
        }
      } finally {
        setLoading(false);
      }
    },
    [searchParams, setSearchParams],
  );

  useEffect(() => {
    const initialCode = searchParams.get('code');
    if (initialCode && !activePassport) {
      void loadPassport(initialCode);
    }
  }, [searchParams, activePassport, loadPassport]);

  useEffect(() => {
    if (activePassport || !jetsonReachable) return;
    let active = true;
    setValvesLoading(true);
    const timer = window.setTimeout(() => {
      fetchValves(query, VALVES_PAGE_SIZE + 1, valvesPage * VALVES_PAGE_SIZE)
        .then((items) => {
          if (!active) return;
          setHasNextValvesPage(items.length > VALVES_PAGE_SIZE);
          setDirectoryValves(items.slice(0, VALVES_PAGE_SIZE));
        })
        .catch(() => {
          if (!active) return;
          setDirectoryValves([]);
          setHasNextValvesPage(false);
        })
        .finally(() => {
          if (active) setValvesLoading(false);
        });
    }, 150);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [activePassport, jetsonReachable, query, valvesPage]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void loadPassport(query);
  };

  const handleNewTestSubmit = async (payload: BenchTestPayload) => {
    if (!activePassport) return;
    setSubmitting(true);
    try {
      const identifier =
        activePassport.passport.passport_number ?? activePassport.passport.passport_id;
      const res = await submitBenchTestOnJetson(identifier, payload);
      const physStatus = res.inference.physics?.status ?? 'PLAUSIBLE';
      if (physStatus === 'IMPLAUSIBLE') {
        toast.warning(
          `Physics IMPLAUSIBLE (marked INVALID) · ML ${res.inference.predicted_condition} ${(
            res.inference.fused_health_index * 100
          ).toFixed(1)}%`,
        );
      } else if (physStatus === 'SUSPICIOUS') {
        toast.warning(
          `Physics Warning (PROVISIONAL) · ${res.inference.predicted_condition} ${(
            res.inference.fused_health_index * 100
          ).toFixed(1)}%`,
        );
      } else {
        toast.success(
          `${res.inference.predicted_condition} · Health ${(
            res.inference.fused_health_index * 100
          ).toFixed(1)}%`,
        );
      }
      await loadPassport(identifier);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Inference failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBackfillSubmit = async (records: BenchTestPayload[]) => {
    if (!activePassport) return;
    setSubmitting(true);
    try {
      const identifier =
        activePassport.passport.passport_number ?? activePassport.passport.passport_id;
      const res = await backfillHistoryOnJetson(identifier, records);
      toast.success(`Processed ${res.records_processed} historical record(s)`);
      await loadPassport(identifier);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Backfill failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecommendationDecision = async (
    recommendationId: string,
    decisionStatus: 'APPROVED' | 'DEFERRED' | 'REJECTED',
  ) => {
    if (!activePassport) return;
    setDecidingId(recommendationId);
    try {
      await updateRecommendationDecisionOnJetson(
        recommendationId,
        decisionStatus,
        decisionComment,
      );
      toast.success(`Recommendation ${decisionStatus.toLowerCase()}`);
      const identifier =
        activePassport.passport.passport_number ?? activePassport.passport.passport_id;
      await loadPassport(identifier);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update decision');
    } finally {
      setDecidingId(null);
    }
  };

  // Resolve visit shown in the 3D Cross-Section Digital Twin & AI Inference Panel (selected row or latest visit)
  const inspectedVisit =
    activePassport?.visits.find((v) => v.visit_id === selectedVisitId) ??
    (activePassport && activePassport.visits.length > 0
      ? activePassport.visits[activePassport.visits.length - 1]
      : undefined);

  const inspectedVisitId = inspectedVisit?.visit_id;
  const primaryHealthPred = activePassport
    ? pickVisitPrimaryHealthPred(activePassport.predictions, inspectedVisitId)
    : undefined;
  const latestConditionPred = activePassport
    ? pickVisitPrediction(activePassport.predictions, inspectedVisitId, 'condition_assessment')
    : undefined;
  const latestRiskPred = activePassport
    ? pickVisitPrediction(activePassport.predictions, inspectedVisitId, 'next_visit_failure_risk')
    : undefined;
  const latestAnomalyPred = activePassport
    ? pickVisitPrediction(activePassport.predictions, inspectedVisitId, 'anomaly_detection')
    : undefined;
  const latestRec =
    activePassport?.recommendations.find((r) => r.visit_id === inspectedVisitId) ??
    activePassport?.recommendations[0];

  const inspectedBench = inspectedVisit?.bench_test;
  const primaryRef = primaryHealthPred?.input_data_reference as
    | {
        fused_health_index?: number;
        health_index_gbdt?: number;
        execution_provider?: string;
        is_cold_start?: boolean;
        features?: Record<string, unknown>;
        physics?: PhysicsPlausibilityOut;
      }
    | undefined;
  const condRef = latestConditionPred?.input_data_reference as
    | {
        probabilities?: Record<string, number>;
        features?: Record<string, unknown>;
        physics?: PhysicsPlausibilityOut;
      }
    | undefined;

  const engineeredFeatures = primaryRef?.features ?? condRef?.features ?? {};
  const conditionProbs = condRef?.probabilities ?? {};

  const inServiceCreep =
    typeof engineeredFeatures.in_service_height_creep_mm === 'number'
      ? engineeredFeatures.in_service_height_creep_mm
      : null;

  const inspectedPhysics: PhysicsPlausibilityOut | null = activePassport
    ? (primaryRef?.physics ??
      condRef?.physics ??
      evaluateBenchPhysicsClient({
        setPressure:
          inspectedBench?.required_set_pressure ?? activePassport.valve.set_pressure,
        pop1: inspectedBench?.pop_1_pressure ?? null,
        pop2: inspectedBench?.pop_2_pressure ?? null,
        reseatPressure: inspectedBench?.reseat_pressure ?? null,
        hgt1: inspectedBench?.height_1_mm ?? null,
        hgt2: inspectedBench?.height_2_mm ?? null,
        pop1FailFlag: inspectedBench?.pop_1_text_fail_flag ?? false,
        valveSize: activePassport.valve.valve_size,
        orificeDesignation: activePassport.valve.orifice_designation,
        prevHgt2:
          inspectedBench?.height_1_mm !== null &&
          inspectedBench?.height_1_mm !== undefined &&
          inServiceCreep !== null
            ? inspectedBench.height_1_mm - inServiceCreep
            : null,
      }).summary)
    : null;

  const latestPrevHgt2 =
    activePassport && activePassport.visits.length > 0
      ? (activePassport.visits[activePassport.visits.length - 1].bench_test?.height_2_mm ??
        null)
      : null;

  const healthOnnxVal = primaryHealthPred?.predicted_value ?? null;
  const fusedHealthVal =
    typeof primaryRef?.fused_health_index === 'number'
      ? primaryRef.fused_health_index
      : (activePassport?.twin_state?.health_score ?? healthOnnxVal);

  // Resolve Remaining Useful Life (RUL) for the inspected visit (or compute client fallback for offline cache)
  const matchedRul =
    activePassport?.rul_predictions?.find((r) => r.visit_id === inspectedVisitId) ??
    activePassport?.rul_predictions?.[0];

  const fallbackRulDays =
    latestConditionPred?.predicted_class === 'FAILED' || (fusedHealthVal ?? 0) <= 0.45
      ? 0
      : Math.min(
          730,
          Math.max(
            15,
            Math.round(
              (Math.max(0, (fusedHealthVal ?? 0.85) - 0.45) / (0.54 / 730)) /
                (1 + 2.0 * (latestRiskPred?.predicted_value ?? 0.15)),
            ),
          ),
        );

  const rulDays = matchedRul?.predicted_rul_days ?? fallbackRulDays;
  const rulMonths = matchedRul?.predicted_rul_months ?? Number((rulDays / 30.44).toFixed(1));
  const rulConfidence = matchedRul?.confidence_level ?? 90;
  const rulDegRate = matchedRul?.degradation_rate_per_day ?? null;
  const rulValidity =
    matchedRul?.prediction_validity_status ?? inspectedPhysics?.validity_impact ?? 'VALID';

  return (
    <div className="max-w-5xl w-full mx-auto px-6 md:px-10 py-10 space-y-10">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Passports</h1>

        <div className="flex items-center gap-2.5">
          <Button variant="outline" onClick={() => setScannerOpen(true)}>
            Scan QR
          </Button>
          <Button onClick={() => setCreateOpen(true)} disabled={!jetsonReachable}>
            New Passport
          </Button>
        </div>
      </div>

      {/* Lookup Bar */}
      {!activePassport && (
        <div className="space-y-8">
          <search>
            <form
              onSubmit={handleSearchSubmit}
              method="GET"
              action="/passports"
              className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-3"
            >
              <label htmlFor={searchInputId} className="block text-xs font-medium text-zinc-500">
                Passport ID, QR URI, or Valve Tag
              </label>
              <div className="flex flex-wrap gap-3">
                <input
                  id={searchInputId}
                  name="code"
                  type="search"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setValvesPage(0);
                  }}
                  placeholder="RV-1936 or DVP-RV-1936"
                  className="flex-1 min-w-56 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
                />
                <Button type="submit" disabled={loading}>
                  {loading ? 'Loading...' : 'Open Passport'}
                </Button>
              </div>
            </form>
          </search>

          {loading ? (
            /* Responsive Passport Detail Loading Skeleton */
            <div
              role="status"
              aria-live="polite"
              aria-busy="true"
              className="space-y-6 animate-pulse"
            >
              <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 p-6 flex flex-col md:flex-row md:items-center justify-between gap-6">
                <div className="space-y-2.5">
                  <div className="h-6 w-36 rounded-lg bg-zinc-200/80 dark:bg-zinc-800" />
                  <div className="h-3.5 w-64 rounded-md bg-zinc-100 dark:bg-zinc-800/70" />
                </div>
                <div className="h-9 w-28 rounded-xl bg-zinc-200/70 dark:bg-zinc-800" />
              </div>
              <div className="h-96 rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80" />
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {[0, 1, 2].map((i) => (
                  <div
                    key={i}
                    className="h-28 rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 p-6 space-y-3"
                  >
                    <div className="h-3 w-20 rounded bg-zinc-200/70 dark:bg-zinc-800" />
                    <div className="h-7 w-24 rounded-lg bg-zinc-200 dark:bg-zinc-800" />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            jetsonReachable && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <h2 className="text-xs font-medium text-zinc-500">Valves</h2>
                    {!valvesLoading && directoryValves.length > 0 && (
                      <span className="text-xs text-zinc-400 dark:text-zinc-500">
                        · Showing {valvesPage * VALVES_PAGE_SIZE + 1}–
                        {valvesPage * VALVES_PAGE_SIZE + directoryValves.length}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={valvesPage === 0 || valvesLoading}
                      onClick={() => setValvesPage((p) => Math.max(0, p - 1))}
                    >
                      Previous
                    </Button>
                    <span className="text-xs font-medium text-zinc-500 px-1.5 tabular-nums">
                      Page {valvesPage + 1}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!hasNextValvesPage || valvesLoading}
                      onClick={() => setValvesPage((p) => p + 1)}
                    >
                      Next
                    </Button>
                  </div>
                </div>

                {valvesLoading ? (
                  <div
                    role="status"
                    aria-label="Loading valves"
                    aria-busy="true"
                    className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
                  >
                    {Array.from({ length: VALVES_PAGE_SIZE }).map((_, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between p-4 rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 animate-pulse"
                      >
                        <div className="space-y-2">
                          <div className="h-4 w-24 rounded-md bg-zinc-200/90 dark:bg-zinc-800" />
                          <div className="h-3 w-36 rounded-md bg-zinc-100 dark:bg-zinc-800/70" />
                        </div>
                        <div className="space-y-2 flex flex-col items-end">
                          <div className="h-4 w-10 rounded-md bg-zinc-200/90 dark:bg-zinc-800" />
                          <div className="h-2.5 w-12 rounded-md bg-zinc-100 dark:bg-zinc-800/70" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : directoryValves.length > 0 ? (
                  <div className="ivlmf-contain-card grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {directoryValves.map((v) => (
                      <button
                        key={v.valve_id}
                        type="button"
                        onClick={() => void loadPassport(v.passport_number ?? v.valve_tag)}
                        className="flex items-center justify-between p-4 rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 hover:border-[#DC3545]/60 text-left transition-colors cursor-pointer"
                      >
                        <div>
                          <div className="text-sm font-semibold">{v.valve_tag}</div>
                          <div className="text-xs text-zinc-500 mt-0.5">
                            {v.secondary_reference ? `${v.secondary_reference} · ` : ''}
                            {v.manufacturer || '—'} · {v.valve_size || '—'}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-sm font-semibold">
                            {v.health_score !== null
                              ? `${(v.health_score * 100).toFixed(0)}%`
                              : 'New'}
                          </div>
                          <div className="text-[11px] text-zinc-500">{v.visit_count} visits</div>
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/60 dark:bg-zinc-900/60 p-8 text-center text-xs text-zinc-500">
                    No matching valves found.
                  </div>
                )}
              </div>
            )
          )}
        </div>
      )}

      {/* Active Passport Workspace */}
      {activePassport && (
        <div className="space-y-8">
          {/* Valve & Passport Identity Strip + Scannable QR Code */}
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto] gap-5 items-stretch">
            <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-5 flex flex-col justify-between">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-xl font-semibold tracking-tight">
                    {activePassport.valve.valve_tag}
                  </h2>
                  {activePassport.valve.secondary_reference && (
                    <span className="text-xs px-2.5 py-0.5 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300">
                      Ref: {activePassport.valve.secondary_reference}
                    </span>
                  )}
                  <span className="text-xs px-2.5 py-0.5 rounded-full border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300">
                    {activePassport.passport.passport_number}
                  </span>
                  {offlineSource && (
                    <span className="text-xs px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                      Offline Cache
                    </span>
                  )}
                </div>

                {activePassport.has_history && jetsonReachable && (
                  <div className="shrink-0">
                    <Button
                      variant={showFollowUpForm ? 'outline' : 'default'}
                      onClick={() => setShowFollowUpForm((v) => !v)}
                    >
                      {showFollowUpForm ? 'Hide Test Form' : 'Log New Test'}
                    </Button>
                  </div>
                )}
              </div>

              {(() => {
                const parsed = parseValveSizeClient(
                  activePassport.valve.valve_size,
                  activePassport.valve.orifice_designation,
                );
                const inletVal =
                  typeof engineeredFeatures.inlet_size_in === 'number'
                    ? engineeredFeatures.inlet_size_in
                    : parsed.inletIn;
                const outletVal =
                  typeof engineeredFeatures.outlet_size_in === 'number'
                    ? engineeredFeatures.outlet_size_in
                    : parsed.outletIn;
                const orificeVal =
                  activePassport.valve.orifice_designation &&
                  activePassport.valve.orifice_designation !== 'NONE'
                    ? activePassport.valve.orifice_designation
                    : parsed.orificeCode !== 'NONE'
                      ? parsed.orificeCode
                      : null;

                const specs: Array<{ label: string; value: string }> = [
                  { label: 'Make', value: activePassport.valve.manufacturer || '—' },
                  { label: 'Type / Style', value: activePassport.valve.model_number || '—' },
                  { label: 'Size', value: activePassport.valve.valve_size || '—' },
                  {
                    label: 'Inlet / Outlet',
                    value: `${inletVal !== null ? `${inletVal}"` : '—'} × ${outletVal !== null ? `${outletVal}"` : '—'}`,
                  },
                  { label: 'Orifice', value: orificeVal || '—' },
                  {
                    label: 'Set Pressure',
                    value:
                      activePassport.valve.set_pressure !== null
                        ? `${activePassport.valve.set_pressure} ${activePassport.valve.pressure_unit || 'bar'}`
                        : '—',
                  },
                  { label: 'Tag Location', value: activePassport.valve.installation_location || '—' },
                  {
                    label: 'Status',
                    value: activePassport.valve.operational_status.replaceAll('_', ' '),
                  },
                ];

                return (
                  <dl className="pt-4 border-t border-zinc-100 dark:border-zinc-800/80 grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-4 text-xs">
                    {specs.map((item) => (
                      <div key={item.label} className="min-w-0 space-y-1">
                        <dt className="text-[11px] text-zinc-500">{item.label}</dt>
                        <dd className="font-medium text-zinc-900 dark:text-zinc-100 break-words">
                          {item.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                );
              })()}
            </div>

            <PassportQrCode
              qrValue={
                activePassport.passport.qr_code_value ??
                `ivlmf://passport/${activePassport.passport.passport_number ?? activePassport.valve.valve_tag}`
              }
              valveTag={activePassport.valve.valve_tag}
              passportNumber={
                activePassport.passport.passport_number ?? `DVP-${activePassport.valve.valve_tag}`
              }
            />
          </div>

          {activePassport.has_history ? (
            <>
              {/* Follow-up Bench Test Form */}
              {showFollowUpForm && (
                <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-5">
                  <h3 className="text-sm font-semibold">
                    New Bench Test (Visit #{activePassport.visits.length + 1})
                  </h3>
                  <BenchTestForm
                    defaultSetPressure={activePassport.valve.set_pressure}
                    valveSize={activePassport.valve.valve_size}
                    orificeDesignation={activePassport.valve.orifice_designation}
                    prevHgt2={latestPrevHgt2}
                    submitting={submitting}
                    onCancel={() => setShowFollowUpForm(false)}
                    onSubmit={handleNewTestSubmit}
                  />
                </div>
              )}

              {/* 3D Cross-Section Digital Twin with Spring & Nozzle Leader Pointers */}
              <ValveCrossSectionTwin
                telemetry={{
                  valveTag: activePassport.valve.valve_tag,
                  setPressure:
                    inspectedBench?.required_set_pressure ?? activePassport.valve.set_pressure,
                  pop1: inspectedBench?.pop_1_pressure ?? null,
                  pop2: inspectedBench?.pop_2_pressure ?? null,
                  reseatPressure: inspectedBench?.reseat_pressure ?? null,
                  hgt1: inspectedBench?.height_1_mm ?? null,
                  hgt2: inspectedBench?.height_2_mm ?? null,
                  inServiceCreepMm: inServiceCreep,
                  healthScore: activePassport.twin_state?.health_score ?? null,
                  predictedCondition: latestConditionPred?.predicted_class ?? null,
                }}
              />

              {/* 4-Card KPI Strip: Health Index · Remaining Useful Life (RUL) · Condition · Next-Visit Risk */}
              {loading || submitting ? (
                <div
                  role="status"
                  aria-label="Updating AI predictions and RUL"
                  aria-busy="true"
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 animate-pulse"
                >
                  {[0, 1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 p-6 space-y-3"
                    >
                      <div className="h-3 w-24 rounded bg-zinc-200/80 dark:bg-zinc-800" />
                      <div className="h-8 w-28 rounded-lg bg-zinc-200 dark:bg-zinc-800" />
                      <div className="h-3 w-36 rounded bg-zinc-100 dark:bg-zinc-800/70" />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                    {/* 1. Fused Health Index */}
                    <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-2">
                      <span className="text-xs font-medium text-zinc-500">Health Index</span>
                      <div className="text-3xl font-semibold">
                        {fusedHealthVal !== null && fusedHealthVal !== undefined
                          ? `${(fusedHealthVal * 100).toFixed(1)}%`
                          : '—'}
                      </div>
                    </div>

                    {/* 2. Remaining Useful Life (RUL) */}
                    <Tooltip
                      content={<RulValidityContent validity={rulValidity} />}
                      className="block h-full"
                    >
                      <div className="h-full rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 hover:border-zinc-300 dark:hover:border-zinc-700 backdrop-blur-sm p-6 space-y-2 cursor-pointer transition-colors">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-zinc-500">
                            Remaining Useful Life
                          </span>
                          <Info className="w-3.5 h-3.5 text-zinc-400" aria-hidden="true" />
                        </div>
                        <div
                          className={`text-3xl font-semibold ${
                            rulDays === 0
                              ? 'text-[#DC3545]'
                              : rulDays < 180
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-zinc-900 dark:text-zinc-100'
                          }`}
                        >
                          {rulDays}d{' '}
                          <span className="text-sm font-normal text-zinc-500">
                            (~{rulMonths} mo)
                          </span>
                        </div>
                        <p className="text-xs text-zinc-500">
                          {rulConfidence.toFixed(0)}% Confidence ·{' '}
                          <span
                            className={
                              rulValidity === 'INVALID'
                                ? 'font-semibold text-[#DC3545]'
                                : rulValidity === 'PROVISIONAL'
                                  ? 'font-medium text-amber-600 dark:text-amber-400'
                                  : 'font-medium text-emerald-700 dark:text-emerald-400'
                            }
                          >
                            {rulValidity}
                          </span>
                        </p>
                      </div>
                    </Tooltip>

                    {/* 3. Predicted Condition */}
                    <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-2">
                      <span className="text-xs font-medium text-zinc-500">Predicted Condition</span>
                      <div
                        className={`text-2xl font-semibold ${
                          latestConditionPred?.predicted_class === 'FAILED'
                            ? 'text-[#DC3545]'
                            : latestConditionPred?.predicted_class === 'SERVICE_OR_DRIFT'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {latestConditionPred?.predicted_class?.replaceAll('_', ' ') ?? '—'}
                      </div>
                    </div>

                    {/* 4. Next-Visit Failure Risk */}
                    <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-2">
                      <span className="text-xs font-medium text-zinc-500">Next-Visit Risk</span>
                      <div className="text-2xl font-semibold">
                        {latestRiskPred?.predicted_value !== null &&
                        latestRiskPred?.predicted_value !== undefined
                          ? `${(latestRiskPred.predicted_value * 100).toFixed(1)}%`
                          : '—'}
                      </div>
                      <p className="text-xs text-zinc-500">
                        {latestAnomalyPred?.predicted_class === 'ANOMALY'
                          ? 'Anomaly flagged'
                          : 'Normal signature'}
                      </p>
                    </div>
                  </div>

                  {/* Physics-Informed Plausibility & Residual Check */}
                  {inspectedPhysics && <PhysicsPlausibilityCard physics={inspectedPhysics} />}

                  {/* Detailed 5-Model AI Inference & RUL Telemetry Breakdown */}
                  <div className="ivlmf-deferred-section rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <h3 className="text-sm font-semibold">
                          AI Inference &amp; RUL Prognosis (Visit #{inspectedVisit?.visit_number ?? 1})
                        </h3>
                        <span className="text-[11px] px-2 py-0.5 rounded-full border border-zinc-200 dark:border-zinc-700 text-zinc-500">
                          {primaryRef?.is_cold_start ? 'Cold-Start' : 'Multi-Visit Context'}
                        </span>
                      </div>
                      <span className="text-xs text-zinc-500">
                        {primaryRef?.execution_provider ?? 'CPUExecutionProvider'} ·{' '}
                        {primaryHealthPred?.inference_latency_ms ?? 1.8} ms
                      </span>
                    </div>

                    {/* Condition Class Probabilities & RUL Parameters */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-1">
                      <div className="space-y-2.5">
                        <span className="text-xs font-medium text-zinc-500">
                          Condition Class Probabilities
                        </span>
                        <div className="grid grid-cols-3 gap-2.5 text-xs">
                          {(['OK', 'SERVICE_OR_DRIFT', 'FAILED'] as const).map((cls) => {
                            const p = conditionProbs[cls];
                            return (
                              <div
                                key={cls}
                                className="rounded-xl border border-zinc-200/70 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/50 p-3 space-y-1"
                              >
                                <div className="text-[11px] text-zinc-500 truncate">
                                  {cls.replaceAll('_', ' ')}
                                </div>
                                <div className="text-sm font-semibold">
                                  {typeof p === 'number' ? `${(p * 100).toFixed(1)}%` : '—'}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      <div className="space-y-2.5">
                        <span className="text-xs font-medium text-zinc-500">
                          RUL &amp; Anomaly Diagnostics
                        </span>
                        <div className="grid grid-cols-2 gap-2.5 text-xs">
                          <Tooltip
                            content={
                              <div className="space-y-1">
                                <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                                  Wear Rate (‰/day)
                                </p>
                                <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
                                  Projected daily drop in Health Index (in parts per thousand per
                                  day), scaled by failure risk, drift, and creep to estimate RUL down
                                  to the 45% threshold.
                                </p>
                              </div>
                            }
                            className="block"
                          >
                            <div className="rounded-xl border border-zinc-200/70 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 bg-zinc-50/60 dark:bg-zinc-950/50 p-3 space-y-1 cursor-pointer transition-colors">
                              <div className="flex items-center justify-between gap-1 text-[11px] text-zinc-500">
                                <span>Wear Rate</span>
                                <Info className="w-3 h-3 text-zinc-400" aria-hidden="true" />
                              </div>
                              <div className="text-sm font-semibold">
                                {rulDegRate !== null
                                  ? `${(rulDegRate * 1000).toFixed(2)}‰/d`
                                  : `${(
                                      ((1 - (fusedHealthVal ?? 0.9)) / Math.max(rulDays, 30)) *
                                      1000
                                    ).toFixed(2)}%/d`}
                              </div>
                            </div>
                          </Tooltip>

                          <Tooltip
                            content={
                              <div className="space-y-1">
                                <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                                  Anomaly Score (Isolation Forest)
                                </p>
                                <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
                                  Measures how typical this bench-test signature is compared to
                                  normal valves. Positive (≥ 0) is normal; negative (&lt; 0) flags an
                                  unusual pattern.
                                </p>
                              </div>
                            }
                            className="block"
                          >
                            <div className="rounded-xl border border-zinc-200/70 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 bg-zinc-50/60 dark:bg-zinc-950/50 p-3 space-y-1 cursor-pointer transition-colors">
                              <div className="flex items-center justify-between gap-1 text-[11px] text-zinc-500">
                                <span>Anomaly Score</span>
                                <Info className="w-3 h-3 text-zinc-400" aria-hidden="true" />
                              </div>
                              <div className="text-sm font-semibold">
                                {latestAnomalyPred?.predicted_value !== null &&
                                latestAnomalyPred?.predicted_value !== undefined
                                  ? latestAnomalyPred.predicted_value.toFixed(3)
                                  : '—'}
                              </div>
                            </div>
                          </Tooltip>
                        </div>
                      </div>
                    </div>

                    {/* Engineered Bench-Test Features */}
                    <div className="pt-3 border-t border-zinc-100 dark:border-zinc-800/80 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
                      <Tooltip
                        content={
                          <div className="space-y-1">
                            <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                              1st Pop Drift
                            </p>
                            <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
                              Percentage difference between 1st pop pressure and nameplate set
                              pressure. ASME/API tolerance is within ±3%.
                            </p>
                          </div>
                        }
                        className="block"
                      >
                        <div className="cursor-pointer rounded-lg p-1.5 -m-1.5 hover:bg-zinc-100/70 dark:hover:bg-zinc-800/50 transition-colors">
                          <span className="text-zinc-500 inline-flex items-center gap-1">
                            1st Pop Drift
                            <Info className="w-3 h-3 text-zinc-400" aria-hidden="true" />
                          </span>
                          <span className="font-semibold block">
                            {fmtNum(engineeredFeatures.first_pop_drift_pct, 2, '%')}
                          </span>
                        </div>
                      </Tooltip>

                      <Tooltip
                        content={
                          <div className="space-y-1">
                            <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                              Repeatability
                            </p>
                            <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
                              Absolute difference between 1st and 2nd pop pressures as a percentage
                              of set pressure. Lower values indicate stable opening.
                            </p>
                          </div>
                        }
                        className="block"
                      >
                        <div className="cursor-pointer rounded-lg p-1.5 -m-1.5 hover:bg-zinc-100/70 dark:hover:bg-zinc-800/50 transition-colors">
                          <span className="text-zinc-500 inline-flex items-center gap-1">
                            Repeatability
                            <Info className="w-3 h-3 text-zinc-400" aria-hidden="true" />
                          </span>
                          <span className="font-semibold block">
                            {fmtNum(engineeredFeatures.pop_repeatability_pct, 2, '%')}
                          </span>
                        </div>
                      </Tooltip>

                      <Tooltip
                        content={
                          <div className="space-y-1">
                            <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                              Blowdown
                            </p>
                            <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
                              Pressure drop from set pressure to reseat pressure (%). Nominal band
                              is 4–12%; too low risks chatter, too high wastes product.
                            </p>
                          </div>
                        }
                        className="block"
                      >
                        <div className="cursor-pointer rounded-lg p-1.5 -m-1.5 hover:bg-zinc-100/70 dark:hover:bg-zinc-800/50 transition-colors">
                          <span className="text-zinc-500 inline-flex items-center gap-1">
                            Blowdown
                            <Info className="w-3 h-3 text-zinc-400" aria-hidden="true" />
                          </span>
                          <span className="font-semibold block">
                            {fmtNum(engineeredFeatures.blowdown_pct, 2, '%')}
                          </span>
                        </div>
                      </Tooltip>

                      <Tooltip
                        content={
                          <div className="space-y-1">
                            <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                              Height Delta (H2 − H1)
                            </p>
                            <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
                              Change in adjusting-screw height during this bench test. Negative
                              means tightened down (higher pop); positive means backed out.
                            </p>
                          </div>
                        }
                        className="block"
                      >
                        <div className="cursor-pointer rounded-lg p-1.5 -m-1.5 hover:bg-zinc-100/70 dark:hover:bg-zinc-800/50 transition-colors">
                          <span className="text-zinc-500 inline-flex items-center gap-1">
                            Height Delta
                            <Info className="w-3 h-3 text-zinc-400" aria-hidden="true" />
                          </span>
                          <span className="font-semibold block">
                            {fmtNum(engineeredFeatures.height_delta_mm, 2, ' mm')}
                          </span>
                        </div>
                      </Tooltip>

                      <Tooltip
                        content={
                          <div className="space-y-1">
                            <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                              In-Service Creep
                            </p>
                            <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
                              Shift in as-found screw height (H1) compared to the previous visit&apos;s
                              as-left height (H2). Large shifts indicate spring relaxation or
                              unlogged tampering.
                            </p>
                          </div>
                        }
                        className="block"
                      >
                        <div className="cursor-pointer rounded-lg p-1.5 -m-1.5 hover:bg-zinc-100/70 dark:hover:bg-zinc-800/50 transition-colors">
                          <span className="text-zinc-500 inline-flex items-center gap-1">
                            In-Service Creep
                            <Info className="w-3 h-3 text-zinc-400" aria-hidden="true" />
                          </span>
                          <span className="font-semibold block">
                            {fmtNum(engineeredFeatures.in_service_height_creep_mm, 2, ' mm')}
                          </span>
                        </div>
                      </Tooltip>

                      <Tooltip
                        content={
                          <div className="space-y-1">
                            <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                              Service Interval
                            </p>
                            <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
                              Number of days elapsed between the previous workshop visit and this
                              test.
                            </p>
                          </div>
                        }
                        className="block"
                      >
                        <div className="cursor-pointer rounded-lg p-1.5 -m-1.5 hover:bg-zinc-100/70 dark:hover:bg-zinc-800/50 transition-colors">
                          <span className="text-zinc-500 inline-flex items-center gap-1">
                            Service Interval
                            <Info className="w-3 h-3 text-zinc-400" aria-hidden="true" />
                          </span>
                          <span className="font-semibold block">
                            {fmtNum(engineeredFeatures.interval_days, 0, ' d')}
                          </span>
                        </div>
                      </Tooltip>
                    </div>
                  </div>
                </div>
              )}

              {/* Recommendation & Engineer Sign-Off Controls */}
              {latestRec && (
                <div className="ivlmf-deferred-section rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="text-sm font-semibold">
                        {latestRec.recommended_action?.replaceAll('_', ' ')}
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300">
                        {latestRec.decision_status}
                      </span>
                    </div>
                    <span className="text-xs text-zinc-500">
                      Priority: {latestRec.risk_priority} · Due:{' '}
                      {latestRec.recommended_due_date ?? 'Immediate'}
                    </span>
                  </div>

                  {latestRec.technical_justification && (
                    <p className="text-xs text-zinc-500 leading-relaxed">
                      {latestRec.technical_justification}
                    </p>
                  )}

                  {jetsonReachable && (
                    <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800/80 flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
                      <div className="flex-1 space-y-1">
                        <label
                          htmlFor={recCommentId}
                          className="block text-[11px] font-medium text-zinc-500"
                        >
                          Engineer Sign-Off Note
                        </label>
                        <input
                          id={recCommentId}
                          name="decision_comments"
                          type="text"
                          value={decisionComment}
                          onChange={(e) => setDecisionComment(e.target.value)}
                          placeholder="Optional review note"
                          className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 px-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          disabled={decidingId === latestRec.recommendation_id}
                          onClick={() =>
                            void handleRecommendationDecision(
                              latestRec.recommendation_id,
                              'APPROVED',
                            )
                          }
                        >
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={decidingId === latestRec.recommendation_id}
                          onClick={() =>
                            void handleRecommendationDecision(
                              latestRec.recommendation_id,
                              'DEFERRED',
                            )
                          }
                        >
                          Defer
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={decidingId === latestRec.recommendation_id}
                          onClick={() =>
                            void handleRecommendationDecision(
                              latestRec.recommendation_id,
                              'REJECTED',
                            )
                          }
                        >
                          Reject
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Visit History Table (click a row to project that visit onto the 3D Digital Twin) */}
              <div className="ivlmf-deferred-section rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-4">
                <div
                  tabIndex={0}
                  role="region"
                  aria-labelledby={tableCaptionId}
                  className="ivlmf-table-wrap"
                >
                  <table className="text-left text-sm">
                    <caption
                      id={tableCaptionId}
                      className="text-left text-sm font-semibold pb-4 text-zinc-900 dark:text-zinc-100"
                    >
                      Visit History ({activePassport.visits.length})
                    </caption>
                    <thead className="bg-zinc-50 dark:bg-zinc-900 text-xs text-zinc-500">
                      <tr>
                        <th className="py-2.5 px-3 font-medium">Visit</th>
                        <th className="py-2.5 px-3 font-medium">Date</th>
                        <th className="py-2.5 px-3 font-medium">Set</th>
                        <th className="py-2.5 px-3 font-medium">1st / 2nd Pop</th>
                        <th className="py-2.5 px-3 font-medium">Reseat</th>
                        <th className="py-2.5 px-3 font-medium">H1 / H2 (mm)</th>
                        <th className="py-2.5 px-3 font-medium">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80 text-xs">
                      {[...activePassport.visits].reverse().map((v) => {
                        const bt = v.bench_test;
                        const isSelected = inspectedVisit?.visit_id === v.visit_id;
                        return (
                          <tr
                            key={v.visit_id}
                            onClick={() => setSelectedVisitId(v.visit_id)}
                            className={`cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-red-50/50 dark:bg-red-950/25'
                                : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/40'
                            }`}
                          >
                            <th scope="row" className="py-3 px-3 font-semibold">
                              #{v.visit_number}
                            </th>
                            <td data-label="Date" className="py-3 px-3 text-zinc-500">
                              {(bt?.test_date ?? v.date_received).slice(0, 10)}
                            </td>
                            <td data-label="Set" className="py-3 px-3">
                              {bt?.required_set_pressure ?? '—'}
                            </td>
                            <td data-label="1st / 2nd Pop" className="py-3 px-3">
                              {bt?.pop_1_pressure ?? '—'} / {bt?.pop_2_pressure ?? '—'}
                            </td>
                            <td data-label="Reseat" className="py-3 px-3">
                              {bt?.reseat_pressure ?? '—'}
                            </td>
                            <td data-label="H1 / H2 (mm)" className="py-3 px-3">
                              {bt?.height_1_mm ?? '—'} / {bt?.height_2_mm ?? '—'}
                            </td>
                            <td data-label="Result" className="py-3 px-3 font-medium">
                              {bt?.test_result ?? v.disposition}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : (
            /* Empty Passport Branching Workspace */
            <div className="space-y-6">
              {emptyFlowMode === 'choose' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <button
                    type="button"
                    disabled={!jetsonReachable}
                    onClick={() => setEmptyFlowMode('backfill')}
                    className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 hover:border-[#DC3545] p-8 text-left space-y-2 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <div className="text-base font-semibold">Add Old Test Records</div>
                    <p className="text-xs text-zinc-500">
                      Enter past bench records first so Edge AI computes drift and creep history.
                    </p>
                  </button>

                  <button
                    type="button"
                    disabled={!jetsonReachable}
                    onClick={() => setEmptyFlowMode('new-test')}
                    className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 hover:border-[#DC3545] p-8 text-left space-y-2 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <div className="text-base font-semibold">Input New Test Directly</div>
                    <p className="text-xs text-zinc-500">
                      No old records available — log today&apos;s bench test for immediate
                      inference.
                    </p>
                  </button>
                </div>
              )}

              {emptyFlowMode === 'backfill' && (
                <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-5">
                  <h3 className="text-sm font-semibold">Historical Test Records</h3>
                  <HistoricalBackfillForm
                    defaultSetPressure={activePassport.valve.set_pressure}
                    submitting={submitting}
                    onCancel={() => setEmptyFlowMode('choose')}
                    onSubmit={handleBackfillSubmit}
                  />
                </div>
              )}

              {emptyFlowMode === 'new-test' && (
                <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-5">
                  <h3 className="text-sm font-semibold">New Bench Test</h3>
                  <BenchTestForm
                    defaultSetPressure={activePassport.valve.set_pressure}
                    valveSize={activePassport.valve.valve_size}
                    orificeDesignation={activePassport.valve.orifice_designation}
                    submitting={submitting}
                    onCancel={() => setEmptyFlowMode('choose')}
                    onSubmit={handleNewTestSubmit}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <QrScannerDialog
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(code) => {
          setQuery(code);
          void loadPassport(code);
        }}
      />

      <CreatePassportDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(detail) => {
          setActivePassport(detail);
          setSelectedVisitId(null);
          setOfflineSource(false);
          setEmptyFlowMode('choose');
          setSearchParams({
            code: detail.passport.passport_number ?? detail.valve.valve_tag,
          });
        }}
      />
    </div>
  );
}
