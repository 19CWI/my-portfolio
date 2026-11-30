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

export function visitorAutoReply(message: StoredMessage, siteName: string): OutgoingEmail {
  return {
    to: message.email,
    subject: `Thanks for reaching out — ${siteName}`,
    text: [
      `Hi ${message.name},`,
      '',
      "Thanks for your message! I've received it and will get back to you as soon as I can.",
      '',
      'For reference, here is what you sent:',
      '',
      message.message
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n'),
      '',
      `— ${siteName}`,
    ].join('\n'),
  };
}
