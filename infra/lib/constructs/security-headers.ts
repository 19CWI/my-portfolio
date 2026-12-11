import { Duration, Stack } from 'aws-cdk-lib';
import {
  HeadersFrameOption,
  HeadersReferrerPolicy,
  ResponseHeadersPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { Construct } from 'constructs';
import type { CspMode } from '../csp';

export interface SecurityHeadersProps {
  /** The policy for `mode`, from `contentSecurityPolicy` in lib/csp.ts. */
  contentSecurityPolicy: string;
  mode: CspMode;
}

/**
 * The site's response headers policy. It replaces the managed SecurityHeadersPolicy (one behavior
 * takes one response headers policy), so it carries the managed headers too:
 * - Referrer-Policy, HSTS (max-age only: includeSubDomains/preload would bind other subdomains) and
 *   X-Content-Type-Options as the managed policy sends them;
 * - X-Frame-Options DENY (was SAMEORIGIN), matching `frame-ancestors 'none'`;
 * - X-XSS-Protection: 0 (was `1; mode=block`), current guidance alongside a CSP;
 * - the CSP: enforcing through the security-headers block, or Report-Only as a custom header
 *   (CloudFront's security-headers block only emits the enforcing header).
 * Named `<stack>-site-headers`: the toolkit grant is scoped to this policy's physical ID.
 */
export class SecurityHeaders extends Construct {
  readonly policy: ResponseHeadersPolicy;

  constructor(scope: Construct, id: string, props: SecurityHeadersProps) {
    super(scope, id);
    const enforce = props.mode === 'enforce';
    this.policy = new ResponseHeadersPolicy(this, 'Policy', {
      responseHeadersPolicyName: Stack.of(this).stackName + '-site-headers',
      comment: `Site security headers; CSP ${props.mode}; I4 case 2`,
      securityHeadersBehavior: {
        ...(enforce && {
          contentSecurityPolicy: {
            contentSecurityPolicy: props.contentSecurityPolicy,
            override: true,
          },
        }),
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: HeadersFrameOption.DENY, override: true },
        referrerPolicy: {
          referrerPolicy: HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
        strictTransportSecurity: {
          accessControlMaxAge: Duration.seconds(31_536_000),
          override: true,
        },
        xssProtection: { protection: false, override: true },
      },
      ...(!enforce && {
        customHeadersBehavior: {
          customHeaders: [
            {
              header: 'Content-Security-Policy-Report-Only',
              value: props.contentSecurityPolicy,
              override: true,
            },
          ],
        },
      }),
    });
  }
}
