import { Link } from 'react-router';
import { site } from '../../content/site';
import { assetUrl } from '../../lib/assetUrl';
import { ThemeToggle } from '../theme/ThemeToggle';

export function Header() {
  return (
    <header className="border-b border-line">
      <div className="mx-auto flex max-w-(--content-max) flex-wrap items-center justify-between gap-x-6 gap-y-4 px-(--gutter) py-6">
        {/* Identity block: name plus short secondary lines (headline; room for e.g. a location). */}
        <div className="flex min-w-0 flex-col gap-0.5">
          <Link
            to="/about"
            className="text-xl font-semibold tracking-tight text-fg transition-colors hover:text-accent"
          >
            {site.name}
          </Link>
          <p className="text-sm text-fg-muted">
            {site.headline}
            {site.location && (
              <>
                <span aria-hidden="true"> · </span>
                <span className="sr-only">, </span>
                {site.location}
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <ThemeToggle />
          <a
            href={assetUrl(site.resumePath)}
            download
            className="rounded-lg border border-line-strong px-3.5 py-1.5 text-sm font-medium text-fg transition-colors hover:border-accent hover:text-accent"
          >
            Download résumé
          </a>
        </div>
      </div>
    </header>
  );
}
