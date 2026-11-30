import { ContactForm } from '../components/contact/ContactForm';
import { site } from '../content/site';

export function ContactPage() {
  return (
    <>
      <title>{`Contact | ${site.name}`}</title>
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Contact</h1>
      <p className="mt-2 mb-8 max-w-xl text-fg-muted">
        Have a question or an opportunity in mind? Send me a message and I&apos;ll get back to you.
      </p>
      <ContactForm />
    </>
  );
}
