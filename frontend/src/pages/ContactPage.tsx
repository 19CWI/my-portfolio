import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { PageMeta } from '../components/seo/PageMeta';
import { pageSeo } from '../content/seo';
import { ContactForm } from '../components/contact/ContactForm';
import { BEACON_LOADED_AT_BOOT } from '../lib/bootDocument';
import { loadDocument } from '../lib/documentNavigation';

const CONTACT_PATH = '/contact';
/**
 * Marks the one reload into an isolated document. CloudFront's default behavior ignores query
 * strings (CachingOptimized; the viewer function routes on the path), so this URL still serves
 * contact/index.html. Never part of the canonical URL: PageMeta gets the bare path.
 */
const ISOLATION_MARKER = 'isolated';
const ISOLATED_URL = `${CONTACT_PATH}?${ISOLATION_MARKER}=1`;

/**
 * The prerendered /contact document never has the beacon. If this route renders in one that
 * booted with it (the SPA shell, e.g. /CONTACT), load /contact as its own document instead of the
 * form: once. If the marked document still booted with the beacon (a server that answers /contact
 * with the shell, e.g. a misconfigured preview), stop and say so rather than reload forever.
 * Decided from the document as it booted, not the live DOM (lib/bootDocument.ts).
 */
export function ContactPage() {
  const { search } = useLocation();
  const alreadyReloaded = new URLSearchParams(search).has(ISOLATION_MARKER);
  const isolationFailed = BEACON_LOADED_AT_BOOT && alreadyReloaded;
  useEffect(() => {
    if (!BEACON_LOADED_AT_BOOT) return;
    if (isolationFailed) {
      console.warn(
        'Contact form: the isolated /contact document still loaded the analytics beacon; not reloading again.',
      );
    } else {
      loadDocument(ISOLATED_URL);
    }
  }, [isolationFailed]);

  if (BEACON_LOADED_AT_BOOT) {
    return (
      <p className="text-fg-muted">
        {isolationFailed && (
          <>The contact form couldn&apos;t be isolated from analytics on this page. </>
        )}
        <a href={CONTACT_PATH} className="font-medium text-accent underline underline-offset-4">
          Open the contact form
        </a>
      </p>
    );
  }

  return (
    <>
      <PageMeta path="/contact" {...pageSeo['/contact']} />
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Contact</h1>
      <p className="mt-2 mb-8 max-w-xl text-fg-muted">
        Have a question or an opportunity in mind? Send me a message and I&apos;ll get back to you.
      </p>
      <ContactForm />
    </>
  );
}
