/**
 * Theme preference store (light / dark / follow system), persisted in localStorage.
 *
 * Browser-only: every function here touches `window`/`document` and must only be called from
 * effects, event handlers or `useSyncExternalStore` client snapshots — never during a server render.
 * The inline script in `index.html` applies the same logic before first paint (no theme flash);
 * keep `THEME_STORAGE_KEY` and the resolution rules in sync with it.
 */
export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'portfolio-theme';
export const DARK_QUERY = '(prefers-color-scheme: dark)';

const listeners = new Set<() => void>();

function isPreference(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function readThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isPreference(stored) ? stored : 'system';
  } catch {
    // Storage can be blocked (privacy mode, sandboxed iframes): fall back to the system theme.
    return 'system';
  }
}

export function systemPrefersDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches;
}

export function resolveTheme(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (preference === 'system') return systemDark ? 'dark' : 'light';
  return preference;
}

/** Applies the theme to `<html>`: the `dark` class drives Tailwind's `dark:` variant and tokens. */
export function applyTheme(preference: ThemePreference = readThemePreference()): void {
  const theme = resolveTheme(preference, systemPrefersDark());
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;
}

export function setThemePreference(preference: ThemePreference): void {
  try {
    if (preference === 'system') window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Not persisted, but still applied for this page view.
  }
  applyTheme(preference);
  listeners.forEach((notify) => notify());
}

/** `useSyncExternalStore` subscription: local changes, other tabs, and OS theme changes. */
export function subscribeTheme(notify: () => void): () => void {
  const onExternalChange = () => {
    applyTheme();
    notify();
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_STORAGE_KEY || e.key === null) onExternalChange();
  };
  const media = typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null;

  listeners.add(notify);
  window.addEventListener('storage', onStorage);
  media?.addEventListener('change', onExternalChange);
  return () => {
    listeners.delete(notify);
    window.removeEventListener('storage', onStorage);
    media?.removeEventListener('change', onExternalChange);
  };
}
