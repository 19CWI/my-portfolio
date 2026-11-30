import { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';

/**
 * After a client-side page change, move focus to the new page's `<h1>` (or `<main>`) so screen
 * readers announce it, and replay the page fade-in. Skipped on first load, for same-page hash
 * links, and for redirects (`<Navigate replace>`, e.g. `/` → `/about`).
 *
 * @param mainId id of the `<main>` landmark (also the skip-link target).
 */
export function useRouteFocus(mainId: string) {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const previous = useRef<string | null>(null);

  useEffect(() => {
    const last = previous.current;
    previous.current = pathname;
    if (last === null || last === pathname || navigationType === 'REPLACE') return;

    const main = document.getElementById(mainId);
    if (!main) return;
    const target = main.querySelector<HTMLElement>('h1') ?? main;
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    // The navigation provider owns scrolling (top of page or hash target).
    target.focus({ preventScroll: true });

    // Restart the CSS fade (index.css `.page-enter`, disabled under reduced motion).
    main.classList.remove('page-enter');
    void main.offsetWidth;
    main.classList.add('page-enter');
  }, [pathname, navigationType, mainId]);
}
