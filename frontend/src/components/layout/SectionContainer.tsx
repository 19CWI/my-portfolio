import { useCallback, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { useNavigation } from '../navigation/NavigationProvider';

interface SectionContainerProps {
  /** Anchor id, reachable as <page>#<id>. Must match the section id in `content/pages.ts`. */
  id: string;
  title: string;
  subtitle?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * A titled, anchor-addressable section of a page. Registers itself with the navigation
 * scroll-spy and offsets its scroll position for the sticky nav (`--nav-offset`).
 */
export function SectionContainer({
  id,
  title,
  subtitle,
  className,
  children,
}: SectionContainerProps) {
  const { registerSection } = useNavigation();
  const ref = useCallback(
    (el: HTMLElement | null) => (el ? registerSection(id, el) : undefined),
    [id, registerSection],
  );
  const headingId = `${id}-heading`;

  return (
    <section
      id={id}
      ref={ref}
      aria-labelledby={headingId}
      className={cn('scroll-mt-(--nav-offset) py-8 first:pt-0', className)}
    >
      <header className="mb-6">
        <h2 id={headingId} className="text-2xl font-semibold tracking-tight">
          {title}
        </h2>
        {subtitle && <div className="mt-1 text-slate-500">{subtitle}</div>}
      </header>
      {children}
    </section>
  );
}
