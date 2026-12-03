import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { ContactRequest } from '@portfolio/shared';
import { loadContactConfig, type ContactConfig } from './contact.config';
import { ContactService } from './contact.service';
import type { Mailer, MessageStore, OutgoingEmail, StoredMessage } from './ports';

const config: ContactConfig = {
  mode: 'local',
  messagesBucket: 'bucket',
  ownerEmail: 'owner@example.com',
  senderEmail: 'owner@example.com',
};

const request: ContactRequest = {
  name: 'Ada',
  email: 'ada@example.com',
  subject: 'Hello',
  message: 'Hello there, nice portfolio!',
  website: '',
};

function setup(overrides: Partial<ContactConfig> = {}) {
  const saved: StoredMessage[] = [];
  const sent: OutgoingEmail[] = [];
  const store: MessageStore = {
    save: vi.fn(async (m: StoredMessage) => {
      saved.push(m);
      return `messages/${m.id}.json`;
    }),
  };
  const mailer: Mailer = { send: vi.fn(async (e: OutgoingEmail) => void sent.push(e)) };
  const service = new ContactService({ ...config, ...overrides }, store, mailer);
  return { service, store, mailer, saved, sent };
}

describe('ContactService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('stores the message and notifies the owner with reply-to set to the visitor', async () => {
    const { service, saved, sent } = setup();

    const result = await service.submit(request);

    expect(result.discarded).toBe(false);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: result.id, name: 'Ada' });
    expect(saved[0]).not.toHaveProperty('website');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'owner@example.com', replyTo: 'ada@example.com' });
  });

  it('discards honeypot submissions without storing or emailing', async () => {
    const { service, store, mailer } = setup();

    const result = await service.submit({ ...request, website: 'http://spam.example' });

    expect(result.discarded).toBe(true);
    expect(store.save).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('sends only the owner notification with a stale auto-reply setting', async () => {
    vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', undefined);
    vi.stubEnv('MESSAGES_BUCKET', undefined);
    vi.stubEnv('OWNER_EMAIL', 'owner@example.com');
    vi.stubEnv('AUTO_REPLY_ENABLED', 'true');
    const { service, saved, sent } = setup(loadContactConfig());

    await service.submit(request);

    expect(saved).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'owner@example.com', replyTo: 'ada@example.com' });
  });

  it('still succeeds when email delivery fails, because the message is already stored', async () => {
    const logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, mailer, saved } = setup();
    (mailer.send as Mock).mockRejectedValue(new Error('SES down'));

    const result = await service.submit(request);
    expect(result.discarded).toBe(false);
    expect(saved).toHaveLength(1);
    // The CloudWatch Logs metric filter relies on this failure phrase.
    expect(logError).toHaveBeenCalledWith(`Owner notification failed for ${result.id}: SES down`);
  });

  it('fails when the message cannot be stored', async () => {
    const { service, store, mailer } = setup();
    (store.save as Mock).mockRejectedValue(new Error('S3 down'));

    await expect(service.submit(request)).rejects.toThrow('S3 down');
    expect(mailer.send).not.toHaveBeenCalled();
  });
});
