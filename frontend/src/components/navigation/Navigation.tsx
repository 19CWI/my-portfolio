import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { isUntracked } from '../../lib/analyticsIsolation';
import { cn } from '../../lib/cn';
import { useNavigation } from './NavigationProvider';

const pageLinkClass =
  (size: string) =>
  ({ isActive }: { isActive: boolean }) =>
    cn(
      'block rounded-md font-medium whitespace-nowrap transition-colors',
      size,
      isActive
        ? 'bg-accent-soft text-accent'
        : 'text-fg-muted hover:bg-surface-muted hover:text-fg',
    );

/**
 * Untracked pages (the contact form) open as full document loads, never client-side: see
 * lib/analyticsIsolation.ts.
 *
 * Sticky navigation. Top row: page links (≥ md) or a menu button with a disclosure panel (< md).
 * Second row: section anchors for the current page (hybrid routing: /experience#company-a),
 * horizontally scrollable on small screens.
 */
export function Navigation() {
  const { pages, currentPage, activeSectionId } = useNavigation();
  // The menu is open only for the location it was opened on, so any navigation (link, back/forward,
  // hash) closes it without an effect.
  const { key: locationKey } = useLocation();
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const menuOpen = openedAt === locationKey;
  const menuId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);

  // Escape inside the menu (button or panel) closes the menu and returns focus to its button.
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape' || !menuOpen) return;
    e.preventDefault();
    setOpenedAt(null);
    menuButton.current?.focus();
  };

  return (
    <nav
      aria-label="Primary"
      className="sticky top-0 z-40 border-b border-line bg-surface/85 backdrop-blur-md"
    >
      <div className="mx-auto max-w-(--content-max) px-(--gutter)">
        {/* ≥ md: inline page links. */}
        <ul className="hidden gap-1 py-2 md:flex">
          {pages.map((page) => (
            <li key={page.path}>
              <NavLink
                to={page.path}
                reloadDocument={isUntracked(page.path)}
                className={pageLinkClass('px-3 py-1.5 text-sm')}
              >
                {page.label}
              </NavLink>
            </li>
          ))}
        </ul>

        {/* < md: menu button + disclosure panel. */}
        <div className="md:hidden">
          <div className="flex items-center gap-3 py-2">
            <button
              ref={menuButton}
              type="button"
              aria-expanded={menuOpen}
              aria-controls={menuId}
              onKeyDown={onKeyDown}
              onClick={() => setOpenedAt(menuOpen ? null : locationKey)}
              className="inline-flex items-center gap-2 rounded-md border border-line px-3 py-1.5 text-sm font-medium text-fg transition-colors hover:bg-surface-muted"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d={menuOpen ? 'M6 6l12 12M18 6L6 18' : 'M4 7h16M4 12h16M4 17h16'} />
              </svg>
              Menu
            </button>
            {currentPage && (
              <span className="truncate text-sm font-medium text-fg-muted">
                {currentPage.label}
              </span>
            )}
          </div>
          <ul id={menuId} hidden={!menuOpen} className="grid gap-1 border-t border-line py-2">
            {pages.map((page) => (
              <li key={page.path}>
                <NavLink
                  to={page.path}
                  reloadDocument={isUntracked(page.path)}
                  onKeyDown={onKeyDown}
                  className={pageLinkClass('px-3 py-2.5 text-base')}
                >
                  {page.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>

        {currentPage && currentPage.sections.length > 0 && (
          <ul
            aria-label={`${currentPage.label} sections`}
            className="flex gap-1 overflow-x-auto pb-2 [scrollbar-width:thin]"
          >
            {currentPage.sections.map((section) => {
              const isActive = section.id === activeSectionId;
              return (
                <li key={section.id}>
                  <Link
                    to={{ pathname: currentPage.path, hash: section.id }}
                    aria-current={isActive ? 'location' : undefined}
                    className={cn(
                      'block rounded px-2 py-1 text-xs whitespace-nowrap transition-colors',
                      isActive
                        ? 'font-medium text-accent underline decoration-2 underline-offset-[6px]'
                        : 'text-fg-muted hover:text-fg',
                    )}
                  >
                    {section.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </nav>
  );
}
