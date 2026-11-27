import { Home, User, Sun, Moon, ClipboardCheck, QrCode, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { NetworkSettingsDialog } from '@/components/layout/NetworkSettingsDialog';
import { NotificationBell } from '@/components/layout/NotificationBell';
import { Button } from '@/components/ui/button';
import { fetchJetsonHealth, subscribeNetworkConfig } from '@/lib/api';
import {
  formatRoleLabel,
  getWebAuthState,
  initializeWebAuth,
  isAdminOrSuperAdmin,
  subscribeWebAuth,
  switchOperatorRole,
  type WorkshopRole,
} from '@/lib/local-auth';
import { toggleColorScheme } from '@/lib/theme';
import type { HealthResponse } from '@/lib/types';

export default function AppShell({
  children,
  onHealthUpdate,
}: {
  children: ReactNode;
  onHealthUpdate?: (state: { reachable: boolean; health: HealthResponse | null }) => void;
}) {
  const { pathname } = useLocation();

  const [authState, setAuthState] = useState(() => getWebAuthState());
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [isNetworkDialogOpen, setIsNetworkDialogOpen] = useState(false);

  const [jetsonReachable, setJetsonReachable] = useState(false);
  const [jetsonHealth, setJetsonHealth] = useState<HealthResponse | null>(null);
  const [browserOnline, setBrowserOnline] = useState<boolean>(() => navigator.onLine);

  const checkJetson = useCallback(async () => {
    try {
      const res = await fetchJetsonHealth();
      setJetsonReachable(true);
      setJetsonHealth(res);
      onHealthUpdate?.({ reachable: true, health: res });
    } catch {
      setJetsonReachable(false);
      setJetsonHealth(null);
      onHealthUpdate?.({ reachable: false, health: null });
    }
  }, [onHealthUpdate]);

  useEffect(() => {
    const unsubAuth = subscribeWebAuth(() => {
      setAuthState(getWebAuthState());
    });
    initializeWebAuth().catch(() => undefined);

    void checkJetson();
    const pollId = window.setInterval(() => {
      void checkJetson();
    }, 12000);

    const unsubNetCfg = subscribeNetworkConfig(() => {
      void checkJetson();
    });

    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      unsubAuth();
      unsubNetCfg();
      window.clearInterval(pollId);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [checkJetson]);

  const user = authState.user;

  const navItems = [
    { name: 'Dashboard', mobileName: 'Dashboard', href: '/dashboard', icon: Home },
    { name: 'Scan & Passports', mobileName: 'Passports', href: '/passports', icon: QrCode },
    { name: 'Test Sessions', mobileName: 'Tests', href: '/test-results', icon: ClipboardCheck },
    { name: 'Cloud Sync', mobileName: 'Sync', href: '/sync', icon: RefreshCw },
  ];

  const providerShort = jetsonHealth?.ai_engine.active_execution_provider
    ? jetsonHealth.ai_engine.active_execution_provider.replace('ExecutionProvider', '')
    : null;

  return (
    <div className="flex h-screen overflow-hidden bg-[radial-gradient(circle_at_top,_rgba(239,68,68,0.12),_transparent_30%),linear-gradient(135deg,#fff7f7_0%,#f4f4f5_35%,#fafafa_100%)] text-zinc-900 transition-colors duration-300 relative dark:bg-[radial-gradient(circle_at_top,_rgba(239,68,68,0.16),_transparent_30%),linear-gradient(135deg,#09090b_0%,#111827_40%,#09090b_100%)] dark:text-zinc-100">
      {/* Decorative ambient floating & morphing gradient blobs */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -top-16 -left-12 h-72 w-72 md:h-[28rem] md:w-[28rem] bg-red-100/45 blur-3xl animate-morph-float-1 dark:bg-red-950/25" />
        <div className="absolute top-16 -right-16 h-80 w-80 md:h-[30rem] md:w-[30rem] bg-red-100/40 blur-3xl animate-morph-float-2 dark:bg-red-950/25" />
        <div className="absolute -bottom-20 right-1/4 h-80 w-80 md:h-[26rem] md:w-[26rem] bg-zinc-200/40 blur-3xl animate-morph-float-3 dark:bg-zinc-800/30" />
        <div className="absolute -bottom-16 -left-10 h-72 w-72 md:h-96 md:w-96 bg-red-100/30 blur-3xl animate-morph-float-4 dark:bg-red-950/20" />
      </div>

      {/* Invisible overlay to close user dropdown when clicking outside */}
      {isUserMenuOpen && (
        <div className="fixed inset-0 z-40" onClick={() => setIsUserMenuOpen(false)} />
      )}

      {/* Side-Mounted Navbar (Large Screens) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md border-r border-zinc-200 dark:border-zinc-800 flex-shrink-0 relative z-30">
        {/* Logo & Branding */}
        <div className="h-14 px-5 flex items-center gap-3 border-b border-zinc-200 dark:border-zinc-800">
          <Link to="/dashboard" className="flex items-center gap-3">
            <img
              src="/logo.svg"
              alt="Trixt"
              className="h-7 w-auto object-contain text-zinc-900 dark:text-zinc-100"
            />
          </Link>
        </div>

        {/* Side Navigation Links (clean text-only) */}
        <nav aria-label="Primary" className="flex-1 px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const isActive = pathname.startsWith(item.href);
            return (
              <Link
                key={item.name}
                to={item.href}
                aria-current={isActive ? 'page' : undefined}
                className={`block rounded-r-lg px-3.5 py-2.5 text-sm border-l-2 transition-colors ${
                  isActive
                    ? 'border-[#DC3545] bg-red-50 dark:bg-red-950/40 text-[#DC3545] font-semibold'
                    : 'border-transparent text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 hover:text-zinc-900 dark:hover:text-zinc-100'
                }`}
              >
                {item.name}
              </Link>
            );
          })}
        </nav>

        {/* Sidebar Dual-Network Footer */}
        <div className="p-3 border-t border-zinc-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => setIsNetworkDialogOpen(true)}
            className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-950/60 px-3 py-2.5 text-left text-xs hover:border-[#DC3545]/50 transition-colors cursor-pointer space-y-1.5"
          >
            <div className="flex items-center justify-between">
              <span className="font-medium text-zinc-800 dark:text-zinc-200">Jetson Link</span>
              <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                <span
                  className={`h-2 w-2 rounded-full ${
                    jetsonReachable ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                {jetsonReachable ? providerShort || 'Online' : 'Offline'}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-zinc-500">
              <span>Internet Connection</span>
              <span>{browserOnline ? 'Available' : 'Disconnected'}</span>
            </div>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 relative z-10">
        {/* Top Utility Header */}
        <header className="bg-white/90 dark:bg-zinc-900/90 backdrop-blur-md border-b border-zinc-200 dark:border-zinc-800 px-4 md:px-6 h-14 flex items-center justify-between flex-shrink-0 relative z-50">
          {/* Mobile / Tablet-Portrait Logo (hidden on lg where sidebar is shown) */}
          <div className="flex items-center gap-3 lg:hidden">
            <Link to="/dashboard" className="flex items-center">
              <img
                src="/logo.svg"
                alt="Trixt"
                className="h-6 w-auto object-contain text-zinc-900 dark:text-zinc-100"
              />
              <span className="hidden sm:inline font-semibold text-sm border-l border-zinc-200 dark:border-zinc-800 pl-3">
                Valve Info
              </span>
            </Link>
          </div>

          <div className="hidden lg:block" />

          {/* Right side Controls */}
          <div className="flex items-center gap-2">
            {/* Compact Network Status Pill on smaller screens */}
            <button
              type="button"
              onClick={() => setIsNetworkDialogOpen(true)}
              className="lg:hidden inline-flex items-center gap-2 rounded-full border border-zinc-200 dark:border-zinc-700 bg-zinc-100/80 dark:bg-zinc-800/80 px-2.5 py-1 text-xs font-medium cursor-pointer"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  jetsonReachable ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              <span>{jetsonReachable ? `Jetson · ${providerShort || 'Online'}` : 'Jetson Offline'}</span>
            </button>

            <NotificationBell />

            <Button
              variant="ghost"
              size="icon"
              onClick={toggleColorScheme}
              className="text-zinc-600 dark:text-zinc-400 rounded-full h-8 w-8"
            >
              <span className="theme-show-when-dark items-center justify-center">
                <Sun className="w-4 h-4" />
                <span className="sr-only">Switch to light theme</span>
              </span>
              <span className="theme-show-when-light items-center justify-center">
                <Moon className="w-4 h-4" />
                <span className="sr-only">Switch to dark theme</span>
              </span>
            </Button>

            {/* User Menu */}
            <div className="relative">
              <button
                type="button"
                aria-label="Operator account and role menu"
                onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
                className="w-9 h-9 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center border border-zinc-200 dark:border-zinc-700 overflow-hidden hover:ring-2 hover:ring-[#DC3545]/40 transition-all focus:outline-none cursor-pointer"
              >
                <User className="w-4 h-4 text-zinc-500" />
              </button>

              {isUserMenuOpen && (
                <div className="absolute right-0 mt-2 w-64 rounded-xl shadow-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden z-50">
                  <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold truncate">{user.name}</p>
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0 ${
                          user.role === 'super_admin'
                            ? 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300 border border-red-300 dark:border-red-800'
                            : user.role === 'admin'
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                              : user.role === 'engineer'
                                ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 border border-blue-300 dark:border-blue-800'
                                : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700'
                        }`}
                      >
                        {formatRoleLabel(user.role)}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-500 truncate mt-1">{user.email}</p>
                  </div>

                  <div className="px-3 py-2.5 border-b border-zinc-200 dark:border-zinc-800">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold mb-1.5">
                      Workshop Role
                    </p>
                    <div className="grid grid-cols-2 gap-1">
                      {(['technician', 'engineer', 'admin', 'super_admin'] as WorkshopRole[]).map(
                        (r) => (
                          <button
                            key={r}
                            type="button"
                            onClick={() => switchOperatorRole(r)}
                            className={`text-xs px-2 py-1 rounded-md border text-left transition-colors cursor-pointer ${
                              user.role === r
                                ? 'border-[#DC3545] bg-red-50 dark:bg-red-950/40 text-[#DC3545] font-medium'
                                : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                            }`}
                          >
                            {formatRoleLabel(r)}
                          </button>
                        ),
                      )}
                    </div>
                  </div>

                  <div className="p-1.5 space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setIsUserMenuOpen(false);
                        setIsNetworkDialogOpen(true);
                      }}
                      className="w-full text-left px-3 py-2 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-md transition-colors cursor-pointer"
                    >
                      Network Endpoints
                    </button>

                    {isAdminOrSuperAdmin(user.role) && (
                      <Link
                        to="/sync"
                        className="block px-3 py-2 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-md transition-colors"
                        onClick={() => setIsUserMenuOpen(false)}
                      >
                        Tablet Sync Courier
                      </Link>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main Content Area */}
        <main className="flex-1 overflow-y-auto overflow-x-hidden flex flex-col">
          {children}
        </main>

        {/* Bottom Navbar (Smaller Screens Only — 4 columns, no Catalog) */}
        <nav
          aria-label="Mobile Primary"
          className="lg:hidden border-t border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md grid grid-cols-4 text-[10px] uppercase tracking-wider flex-shrink-0 pb-safe relative z-50"
        >
          {navItems.map((item) => {
            const isActive = pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.name}
                to={item.href}
                aria-current={isActive ? 'page' : undefined}
                className={`py-2 flex flex-col items-center gap-1 border-t-2 ${
                  isActive
                    ? 'border-[#DC3545] text-[#DC3545] font-semibold'
                    : 'border-transparent text-zinc-500'
                }`}
              >
                <Icon aria-hidden="true" className="w-4 h-4" />
                {item.mobileName}
              </Link>
            );
          })}
        </nav>
      </div>

      <NetworkSettingsDialog
        open={isNetworkDialogOpen}
        onClose={() => setIsNetworkDialogOpen(false)}
        onSaved={() => void checkJetson()}
      />
    </div>
  );
}
