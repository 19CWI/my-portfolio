import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router';
import type { NavPage } from '../../content/types';
import { useHydrated } from '../../lib/useHydrated';

interface NavigationContextValue {
  pages: NavPage[];
  currentPage: NavPage | undefined;
  /** Id of the section currently in view on the current page (scroll-spy). */
  activeSectionId: string | null;
  /** Called by <SectionContainer> to opt a section into scroll-spy tracking. */
  registerSection: (id: string, element: HTMLElement) => () => void;
}

const NavigationContext = createContext<NavigationContextValue | null>(null);

/** The band of the viewport (below the sticky nav) where a section counts as "active". */
const SPY_ROOT_MARGIN = '-20% 0px -70% 0px';

interface NavigationProviderProps {
  pages: NavPage[];
  children: ReactNode;
}

export function NavigationProvider({ pages, children }: NavigationProviderProps) {
  const { pathname, hash } = useLocation();
  const routeKey = pathname + hash;
  const hashId = hash ? decodeURIComponent(hash.slice(1)) : null;
  // Prerendered HTML never knows the hash: only reflect it in render output after hydration.
  const hydrated = useHydrated();

  // Scroll-spy result, tagged with the URL it was observed on. After navigation the hash target
  // is active until the spy reports something for the new URL (derived, so no setState in effects).
  const [spied, setSpied] = useState<{ routeKey: string; id: string } | null>(null);
  const activeSectionId = spied?.routeKey === routeKey ? spied.id : hydrated ? hashId : null;
  const routeKeyRef = useRef(routeKey);
  useEffect(() => {
    routeKeyRef.current = routeKey;
  }, [routeKey]);

  const sections = useRef(new Map<string, HTMLElement>());
  const visible = useRef(new Set<string>());
  const observer = useRef<IntersectionObserver | null>(null);

  const currentPage = useMemo(
    () => pages.find((p) => pathname === p.path || pathname.startsWith(`${p.path}/`)),
    [pages, pathname],
  );

  // Scroll-spy: the first visible section in document order is active.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).id;
          if (entry.isIntersecting) visible.current.add(id);
          else visible.current.delete(id);
        }
        const ordered = [...sections.current.entries()]
          .filter(([id]) => visible.current.has(id))
          .toSorted(([, a], [, b]) =>
            a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
          );
        if (ordered.length > 0) setSpied({ routeKey: routeKeyRef.current, id: ordered[0][0] });
      },
      { rootMargin: SPY_ROOT_MARGIN },
    );
    observer.current = io;
    sections.current.forEach((el) => io.observe(el));
    return () => {
      io.disconnect();
      observer.current = null;
    };
  }, []);

  const registerSection = useCallback((id: string, element: HTMLElement) => {
    sections.current.set(id, element);
    observer.current?.observe(element);
    return () => {
      observer.current?.unobserve(element);
      sections.current.delete(id);
      visible.current.delete(id);
    };
  }, []);

  // Route/hash changes: scroll to the hash target, or to the top for a new page.
  useEffect(() => {
    if (!hashId) {
      window.scrollTo({ top: 0 });
      return;
    }
    const frame = requestAnimationFrame(() => {
      document.getElementById(hashId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
    // `pathname` is intentionally a trigger: moving between pages without a hash
    // (hashId stays null) must still scroll back to the top.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [pathname, hashId]);

  const value = useMemo<NavigationContextValue>(
    () => ({ pages, currentPage, activeSectionId, registerSection }),
    [pages, currentPage, activeSectionId, registerSection],
  );

  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useNavigation(): NavigationContextValue {
  const ctx = useContext(NavigationContext);
  if (!ctx) throw new Error('useNavigation must be used inside <NavigationProvider>');
  return ctx;
}
