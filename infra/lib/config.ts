import type { App } from 'aws-cdk-lib';

export interface DomainConfig {
  /** e.g. "example.com". */
  domainName: string;
  /** Route 53 public hosted zone that owns the domain, e.g. "example.com". */
  hostedZoneName: string;
  /**
   * That hosted zone's ID, e.g. "Z0123456789ABCDEFGHIJ" (Route 53 console, or
   * `aws route53 list-hosted-zones`). Given here instead of looked up at synth time, so synth
   * needs no AWS credentials and no account-specific cdk.context.json.
   */
  hostedZoneId: string;
  /** Also serve www.<domainName>. */
  includeWww?: boolean;
}

export interface PortfolioConfig {
  account?: string;
  region: string;
  /** Existing sites progress from legacy to cutover to signed. Fresh installations use signed. */
  originStage: 'legacy' | 'cutover' | 'signed';
  /** Activate only after review of the proposed retention period and existing inventory. */
  /** Expire contact messages after 180 days (default on). */
  messageExpiration: boolean;
  /** Optional custom domain. When null the site uses the *.cloudfront.net domain. */
  domain?: DomainConfig | null;
  /** Optional reserved concurrency cap for the contact Lambda (new accounts may not allow it). */
  contactReservedConcurrency?: number;
}

export function loadConfig(app: App): PortfolioConfig {
  const ctx = (app.node.tryGetContext('portfolio') ?? {}) as Partial<PortfolioConfig>;
  const env = process.env;

  const originStage = env.PORTFOLIO_ORIGIN_STAGE ?? ctx.originStage ?? 'signed';
  if (!['legacy', 'cutover', 'signed'].includes(originStage)) {
    throw new Error('PORTFOLIO_ORIGIN_STAGE must be legacy, cutover or signed');
  }
  const expiration = env.PORTFOLIO_MESSAGE_EXPIRATION ?? String(ctx.messageExpiration ?? true);
  if (expiration !== 'true' && expiration !== 'false') {
    throw new Error('PORTFOLIO_MESSAGE_EXPIRATION must be true or false');
  }
  return {
    account: env.CDK_DEFAULT_ACCOUNT,
    // Not CDK_DEFAULT_REGION: the CLI fills it from the host's AWS defaults. Change it in cdk.json.
    region: ctx.region || 'us-east-1',
    originStage: originStage as PortfolioConfig['originStage'],
    messageExpiration: expiration === 'true',
    domain: ctx.domain
      ? { ...ctx.domain, hostedZoneId: env.HOSTED_ZONE_ID || ctx.domain.hostedZoneId || '' }
      : null,
    contactReservedConcurrency: ctx.contactReservedConcurrency,
  };
}
