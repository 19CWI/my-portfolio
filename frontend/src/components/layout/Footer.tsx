import { site } from '../../content/site';

// Computed once at module load: rendering must stay pure.
const YEAR = new Date().getFullYear();

export function Footer() {
  return (
    <footer className="mt-16 border-t border-line">
      <div className="mx-auto flex max-w-(--content-max) flex-col gap-3 px-(--gutter) py-8 text-sm text-fg-muted sm:flex-row sm:items-center sm:justify-between">
        {/* Prerendered at build time, so the year can differ when hydrating in a later year. */}
        <p>
          © <span suppressHydrationWarning>{YEAR}</span> {site.name}
        </p>
        <ul aria-label="Social links" className="flex gap-5">
          {site.socials.map((link) => (
            <li key={link.href}>
              <a
                href={link.href}
                target="_blank"
                rel="noreferrer"
                className="transition-colors hover:text-accent"
              >
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </footer>
  );
}
