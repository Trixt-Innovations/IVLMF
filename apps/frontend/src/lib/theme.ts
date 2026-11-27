import { useEffect, useState } from 'react';

export type ResolvedScheme = 'light' | 'dark';

const STORAGE_KEY = 'color-scheme';
const listeners = new Set<() => void>();

function getMetaElement(): HTMLMetaElement | null {
  return document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
}

function getSystemScheme(): ResolvedScheme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getStoredOverride(): ResolvedScheme | null {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    return val === 'light' || val === 'dark' ? val : null;
  } catch {
    return null;
  }
}

export function getResolvedColorScheme(): ResolvedScheme {
  const metaContent = getMetaElement()?.content;
  if (metaContent === 'light' || metaContent === 'dark') {
    return metaContent;
  }
  const stored = getStoredOverride();
  return stored ?? getSystemScheme();
}

export function toggleColorScheme(): void {
  const current = getResolvedColorScheme();
  const target: ResolvedScheme = current === 'dark' ? 'light' : 'dark';
  const system = getSystemScheme();

  const meta = getMetaElement();
  if (target === system) {
    // User is undoing their override back to OS preference
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    if (meta) meta.content = 'light dark';
  } else {
    try {
      localStorage.setItem(STORAGE_KEY, target);
    } catch {
      // still apply to page even if persistence is blocked
    }
    if (meta) meta.content = target;
  }

  for (const fn of listeners) fn();
}

export function useColorScheme(): {
  resolvedScheme: ResolvedScheme;
  toggle: () => void;
} {
  const [resolvedScheme, setResolvedScheme] = useState<ResolvedScheme>(() =>
    getResolvedColorScheme(),
  );

  useEffect(() => {
    const sync = () => setResolvedScheme(getResolvedColorScheme());
    listeners.add(sync);

    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    mql.addEventListener('change', sync);

    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        const meta = getMetaElement();
        if (meta) {
          meta.content =
            e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'light dark';
        }
        sync();
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      listeners.delete(sync);
      mql.removeEventListener('change', sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return { resolvedScheme, toggle: toggleColorScheme };
}
