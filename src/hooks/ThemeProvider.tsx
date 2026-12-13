import { useEffect, useState, type ReactNode } from 'react';
import { persistToDisk } from './prefsBackend';
import {
  ThemeContext,
  type ResolvedTheme,
  type ThemeContextValue,
  type ThemePreference,
} from './useTheme';

const STORAGE_KEY = 'cl-theme';
// Custom event dispatched by hydratePrefs() after it loads the on-disk theme
// into localStorage at startup; keep in sync with prefsBackend's KEY_EVENTS.
const STORAGE_EVENT = 'cl-theme-changed';
const DARK_QUERY = '(prefers-color-scheme: dark)';

function isPreference(v: unknown): v is ThemePreference {
  return v === 'dark' || v === 'system' || v === 'light';
}

function readStoredPreference(): ThemePreference {
  if (typeof localStorage === 'undefined') return 'light';
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === null) return 'light';
  // hydratePrefs() mirrors disk values as JSON (e.g. `"dark"`); older builds
  // wrote the bare string (`dark`). Accept both.
  if (isPreference(saved)) return saved;
  try {
    const parsed = JSON.parse(saved);
    if (isPreference(parsed)) return parsed;
  } catch {
    /* ignore */
  }
  return 'light';
}

function systemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(readStoredPreference);
  const [systemResolved, setSystemResolved] = useState<ResolvedTheme>(systemTheme);

  // Track the OS color scheme so the app stays in sync if the user flips their
  // OS theme while ClaudeLens is open. The listener runs regardless of the
  // current preference (the initial value already comes from systemTheme()),
  // which avoids a synchronous re-sync inside the effect; `resolved` below only
  // consumes it when the preference is 'system'.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(DARK_QUERY);
    const onChange = (e: MediaQueryListEvent) => setSystemResolved(e.matches ? 'dark' : 'light');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Re-read the preference when hydratePrefs() loads the on-disk value into
  // localStorage at startup (or another window changes it). Under the packaged
  // file:// origin localStorage isn't durable, so disk is the source of truth.
  useEffect(() => {
    const sync = () => setPreferenceState(readStoredPreference());
    window.addEventListener(STORAGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(STORAGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const resolved: ResolvedTheme = preference === 'system' ? systemResolved : preference;

  // Keep the document and local cache in sync, also when the OS theme changes.
  // Only an explicit edit writes to disk. Startup and hydration render cached
  // values that could be older than the current on-disk preference.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolved);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(preference));
    } catch {
      /* ignore */
    }
  }, [resolved, preference]);

  function setPreference(next: ThemePreference) {
    setPreferenceState(next);
    persistToDisk(STORAGE_KEY, next);
  }

  const value: ThemeContextValue = {
    preference,
    resolved,
    setPreference,
  };

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
