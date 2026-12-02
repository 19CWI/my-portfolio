import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { SesMailer } from './ses-mailer';

describe('SesMailer', () => {
  const send = vi.spyOn(SESv2Client.prototype, 'send').mockImplementation(async () => ({
    $metadata: {},
  }));
  const email = { to: 'owner@example.com', subject: 'Hi', text: 'Hello' };
  const sent = () => (send.mock.calls[0][0] as unknown as SendEmailCommand).input;

  afterEach(() => send.mockClear());
  // The spy patches the shared SESv2Client prototype; put it back for other suites in this worker.
  afterAll(() => send.mockRestore());

  it('sends through the configured configuration set', async () => {
    await new SesMailer(new SESv2Client({}), 'sender@example.com', 'Stack-contact-mail').send(
      email,
    );

    expect(sent().ConfigurationSetName).toBe('Stack-contact-mail');
    expect(sent().FromEmailAddress).toBe('sender@example.com');
  });

  it('omits the set when not configured', async () => {
    await new SesMailer(new SESv2Client({}), 'sender@example.com').send(email);

    expect(sent().ConfigurationSetName).toBeUndefined();
  });
});
