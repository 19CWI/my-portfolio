import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import {
  readThemePreference,
  resolveTheme,
  setThemePreference,
  subscribeTheme,
  systemPrefersDark,
  type ResolvedTheme,
  type ThemePreference,
} from '../../lib/theme';

interface ThemeContextValue {
  /** What the visitor chose; `system` follows the OS setting. */
  preference: ThemePreference;
  /** The theme actually shown. */
  theme: ResolvedTheme;
  setPreference: (preference: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

// Server snapshots: prerendered HTML always renders the "system" state; the inline script in
// index.html has already applied the real theme to <html>, and React re-reads it after hydration.
const serverPreference = (): ThemePreference => 'system';
const serverSystemDark = () => false;

/**
 * Light / dark / system theme. The DOM (`<html class="dark">`) is only written from event
 * handlers and store subscriptions (see `lib/theme.ts`), never from render.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const preference = useSyncExternalStore(subscribeTheme, readThemePreference, serverPreference);
  const systemDark = useSyncExternalStore(subscribeTheme, systemPrefersDark, serverSystemDark);

  const value = useMemo<ThemeContextValue>(
    () => ({
      preference,
      theme: resolveTheme(preference, systemDark),
      setPreference: setThemePreference,
    }),
    [preference, systemDark],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}
