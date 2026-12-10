import type { App } from 'aws-cdk-lib';
import type { CspMode } from './csp';

// The SYNTH_FIXTURE_* values are for check-only synth (`pnpm check`); never in a release, see
// verifyRelease in scripts/release-assembly.mjs. The release guards repeat the zone and account;
// scripts/deploy-assembly.test.mjs pins them to these values.
/** CDK context key that enables check-only synth. Only `true` or `'true'` enables it. */
export const SYNTH_FIXTURE_CONTEXT = 'portfolio-synth-fixture';
/** Hosted zone ID used by check-only synth when none is configured. */
export const SYNTH_FIXTURE_HOSTED_ZONE_ID = 'Z0123456789ABCDEFGHIJ';
/** Account that check-only synth always uses, whatever the host's credentials. */
export const SYNTH_FIXTURE_ACCOUNT = '000000000000';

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
  /**
   * The SES domain identity's three Easy DKIM tokens (`aws sesv2 get-email-identity`), in SES order.
   * Public DNS data. Set them when the identity already exists, so its CNAMEs can be imported;
   * leave them out for a new identity. The toolkit's `DkimToken1`–`DkimToken3` parameters must hold
   * the same tokens: they are the only DKIM names the execution role may change.
   */
  dkimTokens?: string[];
}

export interface CspConfig {
  /** `report-only` until the stop/go gate, then `enforce` in a reviewed PR. No env override. */
  mode: CspMode;
  /** External script origins the build may load (the Cloudflare beacon). Emitted only when the build has one. */
  scriptOrigins: string[];
  /** Origins scripts may connect to (the Cloudflare beacon endpoint). Emitted with `scriptOrigins`. */
  connectOrigins: string[];
}

const CSP_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d+)?$/;

function cspConfig(raw: unknown): CspConfig {
  const ctx = (raw ?? {}) as Record<string, unknown>;
  const mode = ctx.mode ?? 'report-only';
  if (mode !== 'report-only' && mode !== 'enforce') {
    throw new Error('portfolio.csp.mode must be "report-only" or "enforce"');
  }
  const origins = (key: 'scriptOrigins' | 'connectOrigins') => {
    const list = ctx[key] ?? [];
    if (!Array.isArray(list) || !list.every((o) => typeof o === 'string' && CSP_ORIGIN.test(o))) {
      throw new Error(`portfolio.csp.${key} must be a list of https://host[:port] origins`);
    }
    return list as string[];
  };
  return {
    mode,
    scriptOrigins: origins('scriptOrigins'),
    connectOrigins: origins('connectOrigins'),
  };
}

export interface AccessLogsConfig {
  /** Days before an access log object expires (1-365). */
  retentionDays: number;
}

function accessLogsConfig(raw: unknown): AccessLogsConfig {
  const retentionDays = ((raw ?? {}) as Record<string, unknown>).retentionDays ?? 30;
  if (
    typeof retentionDays !== 'number' ||
    !Number.isInteger(retentionDays) ||
    retentionDays < 1 ||
    retentionDays > 365
  ) {
    throw new Error('portfolio.accessLogs.retentionDays must be a whole number from 1 to 365');
  }
  return { retentionDays };
}

/**
 * Which contact Lambda URL CloudFront calls, staged so that no step swaps the origin and its
 * invoke grants in one update (the H1 review, H1-01):
 * - `function`: the unqualified function URL. The `live` alias URL and its grants exist, unused.
 * - `alias-with-fallback`: the `live` alias URL. The function URL and its grants stay, so
 *   switching back to `function` is an origin-only rollback.
 * - `alias`: the `live` alias URL only; the function URL and its grants are removed.
 */
export type ContactOrigin = 'function' | 'alias-with-fallback' | 'alias';
const CONTACT_ORIGINS: readonly ContactOrigin[] = ['function', 'alias-with-fallback', 'alias'];

export interface PortfolioConfig {
  account?: string;
  region: string;
  /** Expire contact messages under messages/ after 180 days and noncurrent versions after 7 (default on; PORTFOLIO_MESSAGE_EXPIRATION=false keeps them). */
  messageExpiration: boolean;
  /** Optional custom domain. When null the site uses the *.cloudfront.net domain. */
  domain?: DomainConfig | null;
  /** Optional reserved concurrency cap for the contact Lambda (new accounts may not allow it). */
  contactReservedConcurrency?: number;
  /** Check-only synth: fixture account and hosted zone, and a template marker. */
  synthFixture?: boolean;
  /** Content-Security-Policy mode and analytics allowlists (cdk.json › portfolio.csp only). */
  csp: CspConfig;
  /** CloudFront access log retention (cdk.json › portfolio.accessLogs). */
  accessLogs: AccessLogsConfig;
  /** The contact URL CloudFront calls (cdk.json › portfolio.contactOrigin, required). */
  contactOrigin: ContactOrigin;
}

export function loadConfig(app: App): PortfolioConfig {
  const ctx = (app.node.tryGetContext('portfolio') ?? {}) as Partial<
    Omit<PortfolioConfig, 'csp' | 'accessLogs' | 'contactOrigin'>
  > & {
    csp?: unknown;
    accessLogs?: unknown;
    contactOrigin?: unknown;
  };
  const env = process.env;
  const synthFixture = [true, 'true'].includes(app.node.tryGetContext(SYNTH_FIXTURE_CONTEXT));

  const expiration = env.PORTFOLIO_MESSAGE_EXPIRATION ?? String(ctx.messageExpiration ?? true);
  if (expiration !== 'true' && expiration !== 'false') {
    throw new Error('PORTFOLIO_MESSAGE_EXPIRATION must be true or false');
  }
  return {
    account: synthFixture ? SYNTH_FIXTURE_ACCOUNT : env.CDK_DEFAULT_ACCOUNT,
    // Not CDK_DEFAULT_REGION: the CLI fills it from the host's AWS defaults. Change it in cdk.json.
    region: ctx.region || 'us-east-1',
    messageExpiration: expiration === 'true',
    domain: ctx.domain
      ? {
          ...ctx.domain,
          hostedZoneId:
            env.HOSTED_ZONE_ID ||
            ctx.domain.hostedZoneId ||
            (synthFixture ? SYNTH_FIXTURE_HOSTED_ZONE_ID : ''),
        }
      : null,
    contactReservedConcurrency: ctx.contactReservedConcurrency,
    synthFixture,
    csp: cspConfig(ctx.csp),
    accessLogs: accessLogsConfig(ctx.accessLogs),
    contactOrigin: contactOriginConfig(ctx.contactOrigin),
  };
}

// No default: each stage is a reviewed one-line change, and a missing value must not pick one.
function contactOriginConfig(raw: unknown): ContactOrigin {
  if (!CONTACT_ORIGINS.includes(raw as ContactOrigin)) {
    throw new Error('portfolio.contactOrigin must be "function", "alias-with-fallback" or "alias"');
  }
  return raw as ContactOrigin;
}
