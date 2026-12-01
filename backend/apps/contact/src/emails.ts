import type { OutgoingEmail, StoredMessage } from './ports';

export function ownerNotification(message: StoredMessage, ownerEmail: string): OutgoingEmail {
  const subject = message.subject ? `: ${message.subject}` : '';
  return {
    to: ownerEmail,
    replyTo: message.email,
    subject: `[Portfolio] New message from ${message.name}${subject}`,
    text: [
      `From: ${message.name} <${message.email}>`,
      `Received: ${message.receivedAt}`,
      `Subject: ${message.subject || '(none)'}`,
      `Id: ${message.id}`,
      '',
      message.message,
      '',
      '— Reply directly to this email to respond.',
    ].join('\n'),
  };
}
