import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadContactConfig } from './contact.config';

describe('loadContactConfig', () => {
  const awsMode = (lambda: boolean, configurationSet: string) => {
    vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', lambda ? 'contact' : '');
    vi.stubEnv('MESSAGES_BUCKET', 'fixture-bucket');
    vi.stubEnv('OWNER_EMAIL', 'owner@example.com');
    vi.stubEnv('SES_CONFIGURATION_SET', configurationSet);
  };

  afterEach(() => vi.unstubAllEnvs());

  it('requires SES_CONFIGURATION_SET inside Lambda', () => {
    // Without it SES would apply the identity's default set, which the role cannot use.
    awsMode(true, '');
    expect(() => loadContactConfig()).toThrow(/SES_CONFIGURATION_SET/);
  });

  it('reads the set inside Lambda', () => {
    awsMode(true, 'Stack-contact-mail');
    expect(loadContactConfig().sesConfigurationSet).toBe('Stack-contact-mail');
  });

  it('leaves the set optional for local aws mode', () => {
    awsMode(false, '');
    const config = loadContactConfig();
    expect(config.mode).toBe('aws');
    expect(config.sesConfigurationSet).toBeUndefined();
  });
});
