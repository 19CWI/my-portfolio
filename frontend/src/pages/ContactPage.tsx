import { useEffect } from 'react';
import { PageMeta } from '../components/seo/PageMeta';
import { pageSeo } from '../content/seo';
import { ContactForm } from '../components/contact/ContactForm';
import { documentHasAnalyticsBeacon } from '../lib/analyticsIsolation';
import { loadDocument } from '../lib/documentNavigation';

const CONTACT_PATH = '/contact';

export function ContactPage() {
  // The prerendered /contact document never has the beacon. If this route renders in one that
  // does (the SPA shell, e.g. /CONTACT), load /contact as its own document instead of the form.
  const tracked = typeof document !== 'undefined' && documentHasAnalyticsBeacon(document);
  useEffect(() => {
    if (tracked) loadDocument(CONTACT_PATH);
  }, [tracked]);
  if (tracked) {
    return (
      <p className="text-fg-muted">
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
