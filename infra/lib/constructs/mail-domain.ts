import { RemovalPolicy } from 'aws-cdk-lib';
import { type IPublicHostedZone, TxtRecord } from 'aws-cdk-lib/aws-route53';
import {
  DkimIdentity,
  EasyDkimSigningKeyLength,
  EmailIdentity,
  Identity,
  MailFromBehaviorOnMxFailure,
} from 'aws-cdk-lib/aws-ses';
import { Construct } from 'constructs';

/** The custom MAIL FROM domain is `mail.<zone>`. */
export const MAIL_FROM_SUBDOMAIN = 'mail';

/**
 * Mirrors the live console identity that was imported into the stack (plan Task 0.10). Changing a
 * value here is a reviewed update of the live identity, and a value that differs from the live
 * identity shows up as drift after the import. The identity attributes were confirmed against the
 * live identity on 2026-12-03; `dmarcValue` is provisional until the zone's records are read.
 */
export const IMPORTED_IDENTITY = {
  mailFromBehaviorOnMxFailure: MailFromBehaviorOnMxFailure.USE_DEFAULT_VALUE,
  dkimSigning: true,
  nextSigningKeyLength: EasyDkimSigningKeyLength.RSA_2048_BIT,
  feedbackForwarding: true,
  /** The exact live `_dmarc` TXT value, trailing semicolon included. */
  dmarcValue: 'v=DMARC1; p=none;',
} as const;

export interface MailDomainProps {
  zone: IPublicHostedZone;
}

/**
 * The SES domain identity for the hosted zone, with its Easy DKIM CNAMEs, MAIL FROM MX and SPF
 * records, and the DMARC record. The identity was created in the console and imported (so its DKIM
 * tokens never changed), which is why every attribute is pinned to IMPORTED_IDENTITY. No default
 * configuration set: the contact Lambda names the stack's set on every send. The identity is
 * retained if it ever leaves the stack.
 */
export class MailDomain extends Construct {
  readonly identity: EmailIdentity;

  constructor(scope: Construct, id: string, props: MailDomainProps) {
    super(scope, id);
    const { zone } = props;

    this.identity = new EmailIdentity(this, 'Identity', {
      identity: Identity.publicHostedZone(zone),
      dkimIdentity: DkimIdentity.easyDkim(IMPORTED_IDENTITY.nextSigningKeyLength),
      dkimSigning: IMPORTED_IDENTITY.dkimSigning,
      feedbackForwarding: IMPORTED_IDENTITY.feedbackForwarding,
      mailFromDomain: `${MAIL_FROM_SUBDOMAIN}.${zone.zoneName}`,
      mailFromBehaviorOnMxFailure: IMPORTED_IDENTITY.mailFromBehaviorOnMxFailure,
    });
    // EmailIdentityProps has no removalPolicy; this sets DeletionPolicy and UpdateReplacePolicy.
    this.identity.applyRemovalPolicy(RemovalPolicy.RETAIN);

    new TxtRecord(this, 'Dmarc', {
      zone,
      recordName: '_dmarc',
      values: [IMPORTED_IDENTITY.dmarcValue],
    });
  }
}
