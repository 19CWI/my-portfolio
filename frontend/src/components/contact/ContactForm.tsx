import { useState, type ChangeEvent, type SubmitEvent } from 'react';
import {
  API_ROUTES,
  CONTACT_LIMITS,
  validateContactRequest,
  type ApiErrorResponse,
  type ContactFieldErrors as FieldErrors,
  type ContactRequestInput,
} from '@portfolio/shared';
import { cn } from '../../lib/cn';
import { useHydrated } from '../../lib/useHydrated';

type Status = 'idle' | 'submitting' | 'success' | 'error';

const EMPTY: Required<ContactRequestInput> = {
  name: '',
  email: '',
  subject: '',
  message: '',
  website: '',
};

const inputClass =
  'w-full rounded-lg border border-line-strong bg-surface-raised px-3 py-2 text-sm text-fg transition-colors focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none aria-invalid:border-red-600 dark:aria-invalid:border-red-400';

export function ContactForm() {
  const hydrated = useHydrated();
  const [values, setValues] = useState(EMPTY);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [status, setStatus] = useState<Status>('idle');
  const [serverMessage, setServerMessage] = useState('');

  const onChange = (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setValues((v) => ({ ...v, [e.target.name]: e.target.value }));
  };

  const onSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!hydrated || status === 'submitting') return;

    const parsed = validateContactRequest(values);
    if (!parsed.success) {
      setErrors(parsed.fieldErrors);
      return;
    }
    setErrors({});
    setStatus('submitting');
    try {
      const body = JSON.stringify(parsed.data);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (import.meta.env.PROD) {
        const subtle = globalThis.crypto?.subtle;
        if (!subtle) throw new Error('Please use a secure connection to send your message.');
        const digest = await subtle.digest('SHA-256', new TextEncoder().encode(body));
        headers['x-amz-content-sha256'] = Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('');
      }
      const res = await fetch(API_ROUTES.contact, { method: 'POST', headers, body });
      if (!res.ok) {
        const errorResponse = (await res.json().catch(() => null)) as ApiErrorResponse | null;
        if (errorResponse?.fieldErrors) setErrors(errorResponse.fieldErrors);
        throw new Error(
          res.status === 429
            ? 'Too many requests. Please try again in a minute.'
            : (errorResponse?.message ?? 'Something went wrong.'),
        );
      }
      setStatus('success');
      setValues(EMPTY);
    } catch (err) {
      setStatus('error');
      setServerMessage(err instanceof Error ? err.message : 'Something went wrong.');
    }
  };

  if (status === 'success') {
    return (
      <div className="rounded-xl border border-green-200 bg-green-50 p-6 text-green-900 dark:border-green-900 dark:bg-green-950 dark:text-green-100">
        {/* <output> is a native live region (implicit role="status"). */}
        <output className="block">
          <span className="block font-medium">Thanks for reaching out!</span>
          <span className="mt-1 block text-sm">
            Your message was sent. I&apos;ll get back to you soon.
          </span>
        </output>
        <button
          type="button"
          onClick={() => setStatus('idle')}
          className="mt-4 text-sm font-medium underline underline-offset-4"
        >
          Send another message
        </button>
      </div>
    );
  }

  const field = (name: keyof ContactRequestInput) => ({
    id: `contact-${name}`,
    name,
    value: values[name],
    onChange,
    'aria-invalid': errors[name] ? true : undefined,
    'aria-describedby': errors[name] ? `contact-${name}-error` : undefined,
  });

  const errorText = (name: keyof ContactRequestInput) =>
    errors[name] && (
      <p id={`contact-${name}-error`} className="mt-1 text-sm text-red-700 dark:text-red-400">
        {errors[name]![0]}
      </p>
    );

  return (
    <form method="post" onSubmit={onSubmit} noValidate className="grid max-w-xl gap-4">
      <fieldset disabled={!hydrated} className="grid min-w-0 gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="contact-name" className="mb-1 block text-sm font-medium">
              Name
            </label>
            <input
              {...field('name')}
              autoComplete="name"
              maxLength={CONTACT_LIMITS.name}
              className={inputClass}
            />
            {errorText('name')}
          </div>
          <div>
            <label htmlFor="contact-email" className="mb-1 block text-sm font-medium">
              Email
            </label>
            <input
              {...field('email')}
              type="email"
              autoComplete="email"
              maxLength={CONTACT_LIMITS.email}
              className={inputClass}
            />
            {errorText('email')}
          </div>
        </div>
        <div>
          <label htmlFor="contact-subject" className="mb-1 block text-sm font-medium">
            Subject <span className="font-normal text-fg-muted">(optional)</span>
          </label>
          <input {...field('subject')} maxLength={CONTACT_LIMITS.subject} className={inputClass} />
          {errorText('subject')}
        </div>
        <div>
          <label htmlFor="contact-message" className="mb-1 block text-sm font-medium">
            Message
          </label>
          <textarea
            {...field('message')}
            rows={6}
            maxLength={CONTACT_LIMITS.message}
            className={inputClass}
          />
          {errorText('message')}
        </div>

        {/* Honeypot: visually hidden and skipped by keyboard/screen readers; bots tend to fill it. */}
        <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label htmlFor="contact-website">Website</label>
          <input {...field('website')} tabIndex={-1} autoComplete="off" />
        </div>

        {status === 'error' && (
          <p role="alert" className="text-sm text-red-700 dark:text-red-400">
            {serverMessage}
          </p>
        )}

        <button
          type="submit"
          disabled={status === 'submitting'}
          className={cn(
            'justify-self-start rounded-lg bg-accent px-5 py-2.5 text-sm font-medium text-on-accent shadow-sm transition-colors hover:bg-accent-hover',
            'disabled:cursor-not-allowed disabled:opacity-60',
          )}
        >
          {status === 'submitting' ? 'Sending…' : 'Send message'}
        </button>
      </fieldset>
      <noscript>Enable JavaScript to send a message through this form.</noscript>
    </form>
  );
}
