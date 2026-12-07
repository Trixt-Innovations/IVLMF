import { useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import AppShell from '@/components/layout/AppShell';
import type { HealthResponse } from '@/lib/types';
import { AboutPage } from '@/pages/AboutPage';
import { CloudSyncPage } from '@/pages/CloudSyncPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { PassportsPage } from '@/pages/PassportsPage';
import { TestSessionsPage } from '@/pages/TestSessionsPage';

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
            element={<DashboardPage jetsonReachable={jetsonState.reachable} />}
          />
          <Route
            path="/passports"
            element={<PassportsPage jetsonReachable={jetsonState.reachable} />}
          />
          <Route
            path="/bench-tests"
            element={<TestSessionsPage jetsonReachable={jetsonState.reachable} />}
          />
          <Route path="/test-results" element={<Navigate to="/bench-tests" replace />} />
          <Route
            path="/sync"
            element={<CloudSyncPage jetsonReachable={jetsonState.reachable} />}
          />
          <Route path="/about" element={<AboutPage />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </AppShell>
      <Toaster richColors position="top-right" />
    </BrowserRouter>
  );
}
