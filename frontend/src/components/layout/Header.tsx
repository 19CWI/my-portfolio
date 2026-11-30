import { Link } from 'react-router';
import { site } from '../../content/site';
import { assetUrl } from '../../lib/assetUrl';

export function Header() {
  return (
    <header className="border-b border-slate-100">
      <div className="mx-auto flex max-w-(--content-max) items-center justify-between gap-4 px-(--gutter) py-5">
        <Link to="/about" className="group">
          <p className="text-xl font-semibold tracking-tight group-hover:underline">{site.name}</p>
          <p className="text-sm text-slate-500">{site.headline}</p>
        </Link>
        <a
          href={assetUrl(site.resumePath)}
          download
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium hover:bg-slate-50"
        >
          Download résumé
        </a>
      </div>
    </header>
  );
}
