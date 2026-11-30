import { Link, NavLink } from 'react-router';
import { cn } from '../../lib/cn';
import { useNavigation } from './NavigationProvider';

/**
 * Sticky navigation. Top row: page links. Second row: section anchors for the current page
 * (hybrid routing: /experience#company-a). Mobile hamburger menu is on the roadmap; for now the
 * rows scroll horizontally on small screens.
 */
export function Navigation() {
  const { pages, currentPage, activeSectionId } = useNavigation();

  return (
    <nav
      aria-label="Primary"
      className="sticky top-0 z-40 border-b border-slate-200 bg-white/90 backdrop-blur"
    >
      <div className="mx-auto max-w-(--content-max) px-(--gutter)">
        <ul className="flex gap-1 overflow-x-auto py-2">
          {pages.map((page) => (
            <li key={page.path}>
              <NavLink
                to={page.path}
                className={({ isActive }) =>
                  cn(
                    'block rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors',
                    isActive
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                  )
                }
              >
                {page.label}
              </NavLink>
            </li>
          ))}
        </ul>

        {currentPage && currentPage.sections.length > 0 && (
          <ul
            aria-label={`${currentPage.label} sections`}
            className="flex gap-1 overflow-x-auto pb-2"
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
                        ? 'text-slate-900 underline underline-offset-4'
                        : 'text-slate-500 hover:text-slate-900',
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
