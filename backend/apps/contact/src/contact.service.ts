import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ContactRequest } from '@portfolio/shared';
import { CONTACT_CONFIG, type ContactConfig } from './contact.config';
import { ownerNotification, visitorAutoReply } from './emails';
import { MAILER, MESSAGE_STORE, type Mailer, type MessageStore, type StoredMessage } from './ports';

export interface RequestMeta {
  sourceIp?: string;
  userAgent?: string;
}

export interface SubmitResult {
  id: string;
  /** True when the honeypot was filled; nothing was stored or sent. */
  discarded: boolean;
}

@Injectable()
export class ContactService {
  private readonly logger = new Logger(ContactService.name);

  constructor(
    @Inject(CONTACT_CONFIG) private readonly config: ContactConfig,
    @Inject(MESSAGE_STORE) private readonly store: MessageStore,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  /**
   * 1. Honeypot filled → pretend success, do nothing.
   * 2. Persist first (the durable record), so a mail failure never loses a message.
   * 3. Notify the owner; failure is logged, not surfaced (the message is already stored).
   * 4. Optional auto-reply to the visitor; failure is logged only.
   */
  async submit(request: ContactRequest, meta: RequestMeta = {}): Promise<SubmitResult> {
    const id = randomUUID();

    if (request.website) {
      this.logger.warn(`Honeypot triggered (ip=${meta.sourceIp ?? 'unknown'}); discarding`);
      return { id, discarded: true };
    }

    const message: StoredMessage = {
      id,
      receivedAt: new Date().toISOString(),
      name: request.name,
      email: request.email,
      subject: request.subject,
      message: request.message,
      sourceIp: meta.sourceIp,
      userAgent: meta.userAgent,
    };

    const key = await this.store.save(message);
    this.logger.log(`Stored message ${id} at ${key}`);

    try {
      await this.mailer.send(ownerNotification(message, this.config.ownerEmail));
    } catch (err) {
      this.logger.error(`Owner notification failed for ${id}: ${(err as Error).message}`);
    }

    if (this.config.autoReplyEnabled) {
      try {
        await this.mailer.send(visitorAutoReply(message, this.config.siteName));
      } catch (err) {
        this.logger.warn(`Auto-reply failed for ${id}: ${(err as Error).message}`);
      }
    }

    return { id, discarded: false };
  }
}
