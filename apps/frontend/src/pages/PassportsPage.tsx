import { useCallback, useEffect, useId, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { BenchTestForm } from '@/components/passports/BenchTestForm';
import { CreatePassportDialog } from '@/components/passports/CreatePassportDialog';
import { HistoricalBackfillForm } from '@/components/passports/HistoricalBackfillForm';
import { QrScannerDialog } from '@/components/passports/QrScannerDialog';
import { Button } from '@/components/ui/button';
import {
  backfillHistoryOnJetson,
  fetchValves,
  lookupPassportOnJetson,
  submitBenchTestOnJetson,
} from '@/lib/api';
import { lookupOfflinePassport } from '@/lib/tablet-db';
import type {
  BenchTestPayload,
  PassportDetailResponse,
  PredictionOut,
  ValveListItem,
} from '@/lib/types';

function pickLatestPrediction(
  predictions: PredictionOut[],
  type: string,
): PredictionOut | undefined {
  return predictions.find((p) => p.prediction_type === type);
}

export function PassportsPage({ jetsonReachable }: { jetsonReachable: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const searchInputId = useId();
  const tableCaptionId = useId();

  const [query, setQuery] = useState(() => searchParams.get('code') ?? '');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [activePassport, setActivePassport] = useState<PassportDetailResponse | null>(null);
  const [offlineSource, setOfflineSource] = useState(false);
  const [directoryValves, setDirectoryValves] = useState<ValveListItem[]>([]);

  // Empty-passport branching state ('choose' | 'backfill' | 'new-test')
  const [emptyFlowMode, setEmptyFlowMode] = useState<'choose' | 'backfill' | 'new-test'>('choose');
  // Follow-up new-test drawer state when passport already has history
  const [showFollowUpForm, setShowFollowUpForm] = useState(false);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const loadPassport = useCallback(
    async (code: string) => {
      const clean = code.trim();
      if (!clean) return;
      setLoading(true);
      try {
        const detail = await lookupPassportOnJetson(clean);
        setActivePassport(detail);
        setOfflineSource(false);
        setEmptyFlowMode('choose');
        setShowFollowUpForm(false);
        setSearchParams({ code: detail.passport.passport_number ?? detail.valve.valve_tag });
      } catch {
        const cached = await lookupOfflinePassport(clean);
        if (cached) {
          setActivePassport(cached.detail);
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
    [setSearchParams],
  );

  // Auto-load ?code=... when arriving from Dashboard or deep link
  useEffect(() => {
    const initialCode = searchParams.get('code');
    if (initialCode && !activePassport) {
      void loadPassport(initialCode);
    }
  }, [searchParams, activePassport, loadPassport]);

  // Load compact valve directory when no passport is open and Jetson is reachable
  useEffect(() => {
    if (activePassport || !jetsonReachable) return;
    let active = true;
    fetchValves(query, 12)
      .then((items) => {
        if (active) setDirectoryValves(items);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activePassport, jetsonReachable, query]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void loadPassport(query);
  };

  const handleClosePassport = () => {
    setActivePassport(null);
    setOfflineSource(false);
    setSearchParams({});
  };

  const handleNewTestSubmit = async (payload: BenchTestPayload) => {
    if (!activePassport) return;
    setSubmitting(true);
    try {
      const identifier =
        activePassport.passport.passport_number ?? activePassport.passport.passport_id;
      const res = await submitBenchTestOnJetson(identifier, payload);
      toast.success(
        `${res.inference.predicted_condition} · Health ${(
          res.inference.fused_health_index * 100
        ).toFixed(1)}%`,
      );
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

  const latestConditionPred = activePassport
    ? pickLatestPrediction(activePassport.predictions, 'condition_assessment')
    : undefined;
  const latestRiskPred = activePassport
    ? pickLatestPrediction(activePassport.predictions, 'next_visit_failure_risk')
    : undefined;
  const latestAnomalyPred = activePassport
    ? pickLatestPrediction(activePassport.predictions, 'anomaly_detection')
    : undefined;
  const latestRec = activePassport?.recommendations[0];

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
              <label
                htmlFor={searchInputId}
                className="block text-xs font-medium text-zinc-500"
              >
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
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="RV-1936 or DVP-RV-1936"
                  className="flex-1 min-w-56 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
                />
                <Button type="submit" disabled={loading}>
                  {loading ? 'Loading...' : 'Open Passport'}
                </Button>
              </div>
            </form>
          </search>

          {directoryValves.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-xs font-medium text-zinc-500">Valves</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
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
            </div>
          )}
        </div>
      )}

      {/* Active Passport Workspace */}
      {activePassport && (
        <div className="space-y-8">
          {/* Valve & Passport Identity Strip */}
          <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-xl font-semibold">{activePassport.valve.valve_tag}</h2>
                <span className="text-xs px-2.5 py-0.5 rounded-full border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300">
                  {activePassport.passport.passport_number}
                </span>
                {offlineSource && (
                  <span className="text-xs px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                    Offline Cache
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-zinc-500">
                <span>Make: {activePassport.valve.manufacturer || '—'}</span>
                <span>Size: {activePassport.valve.valve_size || '—'}</span>
                <span>
                  Set:{' '}
                  {activePassport.valve.set_pressure !== null
                    ? `${activePassport.valve.set_pressure} ${
                        activePassport.valve.pressure_unit || 'bar'
                      }`
                    : '—'}
                </span>
                <span>Status: {activePassport.valve.operational_status.replaceAll('_', ' ')}</span>
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              {activePassport.has_history && jetsonReachable && (
                <Button
                  variant={showFollowUpForm ? 'outline' : 'default'}
                  onClick={() => setShowFollowUpForm((v) => !v)}
                >
                  {showFollowUpForm ? 'Hide Test Form' : 'Log New Test'}
                </Button>
              )}
              <Button variant="ghost" onClick={handleClosePassport}>
                Change Valve
              </Button>
            </div>
          </div>

          {/* CASE 1: Passport Has History -> Show Predictions + Optional Follow-up Test + Timeline */}
          {activePassport.has_history ? (
            <>
              {/* Follow-up Bench Test Drawer */}
              {showFollowUpForm && (
                <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-5">
                  <h3 className="text-sm font-semibold">
                    New Bench Test (Visit #{activePassport.visits.length + 1})
                  </h3>
                  <BenchTestForm
                    defaultSetPressure={activePassport.valve.set_pressure}
                    submitting={submitting}
                    onCancel={() => setShowFollowUpForm(false)}
                    onSubmit={handleNewTestSubmit}
                  />
                </div>
              )}

              {/* AI Predictions Summary */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-2">
                  <span className="text-xs font-medium text-zinc-500">Health Index</span>
                  <div className="text-3xl font-semibold">
                    {activePassport.twin_state?.health_score !== null &&
                    activePassport.twin_state?.health_score !== undefined
                      ? `${(activePassport.twin_state.health_score * 100).toFixed(1)}%`
                      : '—'}
                  </div>
                  <p className="text-xs text-zinc-500">
                    {latestAnomalyPred?.predicted_class === 'ANOMALY'
                      ? 'Anomaly flagged'
                      : 'Normal signature'}
                  </p>
                </div>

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
                  <p className="text-xs text-zinc-500">
                    Confidence:{' '}
                    {latestConditionPred?.confidence_score !== null &&
                    latestConditionPred?.confidence_score !== undefined
                      ? `${(latestConditionPred.confidence_score * 100).toFixed(0)}%`
                      : '—'}
                  </p>
                </div>

                <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-2">
                  <span className="text-xs font-medium text-zinc-500">Next-Visit Risk</span>
                  <div className="text-2xl font-semibold">
                    {latestRiskPred?.predicted_value !== null &&
                    latestRiskPred?.predicted_value !== undefined
                      ? `${(latestRiskPred.predicted_value * 100).toFixed(1)}%`
                      : '—'}
                  </div>
                  <p className="text-xs text-zinc-500">
                    {latestRec?.recommended_action?.replaceAll('_', ' ') ?? 'Routine monitoring'}
                  </p>
                </div>
              </div>

              {/* Latest Recommendation Banner (concise) */}
              {latestRec && (
                <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold">
                      {latestRec.recommended_action?.replaceAll('_', ' ')}
                    </span>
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
                </div>
              )}

              {/* Responsive Visit & Bench-Test History Table */}
              <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-4">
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
                        return (
                          <tr key={v.visit_id}>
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
            /* CASE 2 & CASE 3: Empty Passport Branching Workspace */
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
