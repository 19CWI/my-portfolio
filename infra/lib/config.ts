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
  siteName: string;
  /** Receives contact-form notifications. Verified as an SES identity on deploy (check your inbox). */
  ownerEmail: string;
  /** From address for emails; defaults to ownerEmail. Must be a verified SES identity. */
  senderEmail: string;
  /**
   * SES identities you already verified outside this stack: email addresses and/or domains
   * (e.g. "example.com"). The stack doesn't create identities for addresses these cover.
   */
  existingSesIdentities: string[];
  /** Requires SES production access (otherwise only verified recipients receive mail). */
  autoReplyEnabled: boolean;
  /** "owner/repo" allowed to deploy via GitHub OIDC. */
  githubRepo: string;
  /** Set if the account already has a token.actions.githubusercontent.com OIDC provider. */
  existingGithubOidcProviderArn?: string;
  apiThrottle: { rateLimit: number; burstLimit: number };
  /** Optional custom domain. When null the site uses the *.cloudfront.net domain. */
  domain?: DomainConfig | null;
  /** Optional reserved concurrency cap for the contact Lambda (new accounts may not allow it). */
  contactReservedConcurrency?: number;
}

/**
 * Reads `context.portfolio` from cdk.json, with environment-variable overrides:
 * OWNER_EMAIL, SENDER_EMAIL, EXISTING_SES_IDENTITIES (comma-separated), AUTO_REPLY_ENABLED,
 * GITHUB_REPOSITORY (set automatically in Actions), EXISTING_GITHUB_OIDC_PROVIDER_ARN, HOSTED_ZONE_ID.
 * Anything you'd rather not commit can be left out of cdk.json and supplied this way instead
 * (.env locally, GitHub secrets in CI).
 */
export function loadConfig(app: App): PortfolioConfig {
  const ctx = (app.node.tryGetContext('portfolio') ?? {}) as Partial<PortfolioConfig>;
  const env = process.env;

  const ownerEmail = env.OWNER_EMAIL || ctx.ownerEmail || '';
  return {
    account: env.CDK_DEFAULT_ACCOUNT,
    region: ctx.region || env.CDK_DEFAULT_REGION || 'us-east-1',
    siteName: ctx.siteName || 'Portfolio',
    ownerEmail,
    senderEmail: env.SENDER_EMAIL || ctx.senderEmail || ownerEmail,
    existingSesIdentities: env.EXISTING_SES_IDENTITIES
      ? env.EXISTING_SES_IDENTITIES.split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : (ctx.existingSesIdentities ?? []),
    autoReplyEnabled: env.AUTO_REPLY_ENABLED
      ? env.AUTO_REPLY_ENABLED === 'true'
      : Boolean(ctx.autoReplyEnabled),
    githubRepo: env.GITHUB_REPOSITORY || ctx.githubRepo || '',
    existingGithubOidcProviderArn:
      env.EXISTING_GITHUB_OIDC_PROVIDER_ARN || ctx.existingGithubOidcProviderArn || undefined,
    apiThrottle: ctx.apiThrottle ?? { rateLimit: 1, burstLimit: 5 },
    domain: ctx.domain
      ? { ...ctx.domain, hostedZoneId: env.HOSTED_ZONE_ID || ctx.domain.hostedZoneId || '' }
      : null,
    contactReservedConcurrency: ctx.contactReservedConcurrency,
  };
}
