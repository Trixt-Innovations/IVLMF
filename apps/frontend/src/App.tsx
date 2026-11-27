import { useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import AppShell from '@/components/layout/AppShell';
import type { HealthResponse } from '@/lib/types';
import { DashboardPage } from '@/pages/DashboardPage';

function StepPlaceholderPage({
  step,
  title,
  description,
}: {
  step: string;
  title: string;
  description: string;
}) {
  return (
    <div className="max-w-4xl w-full mx-auto px-4 md:px-6 py-8">
      <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-sm p-6 space-y-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-[#DC3545]">
          {step}
        </span>
        <h1 className="text-xl font-bold">{title}</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{description}</p>
      </div>
    </div>
  );
}

export default function App() {
  const [jetsonState, setJetsonState] = useState<{
    reachable: boolean;
    health: HealthResponse | null;
  }>({
    reachable: false,
    health: null,
  });

  return (
    <BrowserRouter>
      <AppShell onHealthUpdate={setJetsonState}>
        <Routes>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route
            path="/dashboard"
            element={
              <DashboardPage
                jetsonReachable={jetsonState.reachable}
                jetsonHealth={jetsonState.health}
              />
            }
          />
          <Route
            path="/passports"
            element={
              <StepPlaceholderPage
                step="Up Next — Step 5.3 & 5.4"
                title="Passport Scan, Creation & Branching Bench-Test Workspace"
                description="QR camera scanner, valve passport registration, historical test backfill, and cold-start / follow-up Edge AI inference."
              />
            }
          />
          <Route
            path="/valves"
            element={
              <StepPlaceholderPage
                step="Up Next — Step 5.3"
                title="Searchable Valve & Passport Catalog"
                description="Browse and search valves over Jetson Wi-Fi with health scores, visit counts, and offline fallback."
              />
            }
          />
          <Route
            path="/test-results"
            element={
              <StepPlaceholderPage
                step="Up Next — Step 5.4 & 5.5"
                title="Bench Test Sessions & AI Recommendation Sign-Off"
                description="Review ONNX + GBDT health indices, drift/blowdown diagnostics, and approve/defer maintenance recommendations."
              />
            }
          />
          <Route
            path="/sync"
            element={
              <StepPlaceholderPage
                step="Up Next — Step 5.6"
                title="Tablet Data-Mule Cloud Sync Center"
                description="Pull workshop delta bundles into IndexedDB, sync over office internet, and deliver cloud receipts back to the Jetson."
              />
            }
          />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </AppShell>
      <Toaster richColors position="top-right" />
    </BrowserRouter>
  );
}
