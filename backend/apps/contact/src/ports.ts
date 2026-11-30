import type { ContactRequest } from '@portfolio/shared';

/** A contact submission as persisted. */
export interface StoredMessage extends Omit<ContactRequest, 'website'> {
  id: string;
  receivedAt: string;
  sourceIp?: string;
  userAgent?: string;
}

export const MESSAGE_STORE = Symbol('MESSAGE_STORE');
export interface MessageStore {
  /** Persists the message and returns its storage key. */
  save(message: StoredMessage): Promise<string>;
}

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
}

export const MAILER = Symbol('MAILER');
export interface Mailer {
  send(email: OutgoingEmail): Promise<void>;
}
