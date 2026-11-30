import { Logger } from '@nestjs/common';
import type { Mailer, MessageStore, OutgoingEmail, StoredMessage } from '../ports';
import { S3MessageStore } from './s3-message-store';

/** Local-dev stand-ins: log instead of calling AWS. */
export class ConsoleMessageStore implements MessageStore {
  private readonly logger = new Logger('ConsoleMessageStore');

  async save(message: StoredMessage): Promise<string> {
    const key = S3MessageStore.keyFor(message);
    this.logger.log(`[local] would store ${key}\n${JSON.stringify(message, null, 2)}`);
    return key;
  }
}

export class ConsoleMailer implements Mailer {
  private readonly logger = new Logger('ConsoleMailer');

  async send(email: OutgoingEmail): Promise<void> {
    this.logger.log(`[local] would email ${email.to}: "${email.subject}"\n${email.text}`);
  }
}
