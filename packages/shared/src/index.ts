// Single-file module on purpose: it is consumed as TS source by Vite (frontend),
// SWC + rolldown and Vitest (backend), so it avoids relative imports and module-format quirks.
import { z } from 'zod';

// Before any schema is built or parsed: no JIT, so Zod never probes `new Function('')`
// (allowsEval). The site's CSP has no 'unsafe-eval', and the browser reports the probe as a
// violation even though Zod catches the throw. The Lambda shares this module and the setting;
// the interpreted parser is plenty for one small payload per request.
z.config({ jitless: true });

export const CONTACT_LIMITS = {
  name: 100,
  email: 254,
  subject: 150,
  message: 5000,
} as const;

/** Payload accepted by POST /api/contact. */
export const contactRequestSchema = z.object({
  name: z.string().trim().min(1, 'Please enter your name').max(CONTACT_LIMITS.name),
  email: z.email('Please enter a valid email address').max(CONTACT_LIMITS.email),
  subject: z.string().trim().max(CONTACT_LIMITS.subject).optional().default(''),
  message: z
    .string()
    .trim()
    .min(10, 'Message must be at least 10 characters')
    .max(CONTACT_LIMITS.message),
  /** Honeypot: hidden from humans. Any non-empty value marks the submission as spam. */
  website: z.string().max(500).optional().default(''),
});

export type ContactRequestInput = z.input<typeof contactRequestSchema>;
export type ContactRequest = z.output<typeof contactRequestSchema>;
export type ContactFieldErrors = Partial<Record<keyof ContactRequestInput, string[]>>;

export type ContactValidationResult =
  { success: true; data: ContactRequest } | { success: false; fieldErrors: ContactFieldErrors };

/** Validates a contact payload; used identically by the browser form and the Lambda. */
export function validateContactRequest(input: unknown): ContactValidationResult {
  const result = contactRequestSchema.safeParse(input);
  if (result.success) return { success: true, data: result.data };
  return {
    success: false,
    fieldErrors: z.flattenError(result.error).fieldErrors as ContactFieldErrors,
  };
}

export interface ContactResponse {
  ok: true;
  id: string;
}

export interface ApiErrorResponse {
  ok: false;
  message: string;
  fieldErrors?: ContactFieldErrors;
}

export const API_ROUTES = {
  contact: '/api/contact',
} as const;
