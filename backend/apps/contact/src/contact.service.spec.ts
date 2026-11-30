import { describe, expect, it, vi, type Mock } from 'vitest';
import type { ContactRequest } from '@portfolio/shared';
import type { ContactConfig } from './contact.config';
import { ContactService } from './contact.service';
import type { Mailer, MessageStore, OutgoingEmail, StoredMessage } from './ports';

const config: ContactConfig = {
  mode: 'local',
  messagesBucket: 'bucket',
  ownerEmail: 'owner@example.com',
  senderEmail: 'owner@example.com',
  autoReplyEnabled: false,
  siteName: 'Portfolio',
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
  it('stores the message and notifies the owner with reply-to set to the visitor', async () => {
    const { service, saved, sent } = setup();

    const result = await service.submit(request, { sourceIp: '1.2.3.4', userAgent: 'jest' });

    expect(result.discarded).toBe(false);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: result.id, name: 'Ada', sourceIp: '1.2.3.4' });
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

  it('sends an auto-reply to the visitor when enabled', async () => {
    const { service, sent } = setup({ autoReplyEnabled: true });

    await service.submit(request);

    expect(sent.map((e) => e.to)).toEqual(['owner@example.com', 'ada@example.com']);
  });

  it('still succeeds when email delivery fails, because the message is already stored', async () => {
    const { service, mailer, saved } = setup({ autoReplyEnabled: true });
    (mailer.send as Mock).mockRejectedValue(new Error('SES down'));

    await expect(service.submit(request)).resolves.toMatchObject({ discarded: false });
    expect(saved).toHaveLength(1);
  });

  it('fails when the message cannot be stored', async () => {
    const { service, store, mailer } = setup();
    (store.save as Mock).mockRejectedValue(new Error('S3 down'));

    await expect(service.submit(request)).rejects.toThrow('S3 down');
    expect(mailer.send).not.toHaveBeenCalled();
  });
});
