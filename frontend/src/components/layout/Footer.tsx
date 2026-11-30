import { site } from '../../content/site';

// Computed once at module load: rendering must stay pure.
const YEAR = new Date().getFullYear();

export function Footer() {
  return (
    <footer className="mt-16 border-t border-slate-100">
      <div className="mx-auto flex max-w-(--content-max) flex-col gap-3 px-(--gutter) py-8 text-sm text-slate-500 sm:flex-row sm:items-center sm:justify-between">
        <p>
          © {YEAR} {site.name}
        </p>
        <ul className="flex gap-4">
          {site.socials.map((link) => (
            <li key={link.href}>
              <a href={link.href} target="_blank" rel="noreferrer" className="hover:text-slate-900">
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </footer>
  );
}
