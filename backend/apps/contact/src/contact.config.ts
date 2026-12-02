import { isLambda, requireEnv } from '@app/common';

export const CONTACT_CONFIG = Symbol('CONTACT_CONFIG');

export interface ContactConfig {
  /**
   * `aws`: store in S3 + send via SES (Lambda, or local with MESSAGES_BUCKET set).
   * `local`: log messages/emails to the console; no AWS calls (default for `pnpm dev`).
   */
  mode: 'aws' | 'local';
  messagesBucket: string;
  /** Where new-message notifications are sent. Must be a verified SES identity in sandbox. */
  ownerEmail: string;
  /** From address for all emails. Must be a verified SES identity. */
  senderEmail: string;
  /**
   * SES configuration set named on every send. Required in Lambda: without it SES applies the
   * sender identity's default set, which the function's role is not allowed to use.
   */
  sesConfigurationSet?: string;
}

export function loadContactConfig(): ContactConfig {
  const mode = isLambda() || process.env.MESSAGES_BUCKET ? 'aws' : 'local';
  if (mode === 'local') {
    return {
      mode,
      messagesBucket: 'local',
      ownerEmail: process.env.OWNER_EMAIL || 'owner@example.com',
      senderEmail: process.env.SENDER_EMAIL || 'noreply@example.com',
    };
  }
  const ownerEmail = requireEnv('OWNER_EMAIL');
  return {
    mode,
    messagesBucket: requireEnv('MESSAGES_BUCKET'),
    ownerEmail,
    senderEmail: process.env.SENDER_EMAIL || ownerEmail,
    sesConfigurationSet: isLambda()
      ? requireEnv('SES_CONFIGURATION_SET')
      : process.env.SES_CONFIGURATION_SET || undefined,
  };
}
