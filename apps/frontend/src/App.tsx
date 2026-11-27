import { useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import AppShell from '@/components/layout/AppShell';
import type { HealthResponse } from '@/lib/types';
import { DashboardPage } from '@/pages/DashboardPage';
import { PassportsPage } from '@/pages/PassportsPage';
import { TestSessionsPage } from '@/pages/TestSessionsPage';

function StepPlaceholderPage({ title }: { title: string }) {
  return (
    <div className="max-w-5xl w-full mx-auto px-6 md:px-10 py-10">
      <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-8">
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="text-sm text-zinc-500 mt-1">Ready for Step 5.6.</p>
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
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route
            path="/passports"
            element={<PassportsPage jetsonReachable={jetsonState.reachable} />}
          />
          <Route
            path="/bench-tests"
            element={<TestSessionsPage jetsonReachable={jetsonState.reachable} />}
          />
          <Route path="/test-results" element={<Navigate to="/bench-tests" replace />} />
          <Route path="/sync" element={<StepPlaceholderPage title="Cloud Sync" />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </AppShell>
      <Toaster richColors position="top-right" />
    </BrowserRouter>
  );
}
