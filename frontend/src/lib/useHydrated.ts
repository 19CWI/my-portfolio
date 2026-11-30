import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};

/**
 * `false` during the server render and while hydrating prerendered HTML, then `true` (React
 * re-renders after hydration). `true` immediately for a plain client render. Use it to gate
 * render output that depends on browser-only state (e.g. the URL hash, which servers never see).
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
