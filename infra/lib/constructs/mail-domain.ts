import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import {
  CfnRecordSet,
  type IPublicHostedZone,
  MxRecord,
  type RecordSet,
  TxtRecord,
} from 'aws-cdk-lib/aws-route53';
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
 * Mirrors the live console identity and its records, which were imported into the stack (plan
 * Task 0 results). Changing a value here is a reviewed update of the live resources, and a value
 * that differs from them shows up as drift after the import. Confirmed against the live identity
 * and zone on 2026-12-03.
 */
export const IMPORTED_IDENTITY = {
  mailFromBehaviorOnMxFailure: MailFromBehaviorOnMxFailure.USE_DEFAULT_VALUE,
  dkimSigning: true,
  nextSigningKeyLength: EasyDkimSigningKeyLength.RSA_2048_BIT,
  feedbackForwarding: true,
  /** The exact live `_dmarc` TXT value, trailing semicolon included. */
  dmarcValue: 'v=DMARC1; p=none;',
  /** TTL of all live mail records. */
  recordTtl: Duration.seconds(300),
} as const;

const retain = (resource: { applyRemovalPolicy(policy: RemovalPolicy): void }) =>
  resource.applyRemovalPolicy(RemovalPolicy.RETAIN);

export interface MailDomainProps {
  zone: IPublicHostedZone;
  /**
   * The identity's three Easy DKIM tokens, in the order SES lists them. Required to import an
   * existing identity's records (an import template can't resolve one imported resource's
   * attributes in another). Leave unset for a new identity: the CNAMEs then use its attributes.
   */
  dkimTokens?: readonly string[];
}

/**
 * The SES domain identity for the hosted zone, with its Easy DKIM CNAMEs, MAIL FROM MX and SPF
 * records, and the DMARC record. The identity and records were created in the console and imported,
 * so every value mirrors IMPORTED_IDENTITY and the records are declared here (`Identity.domain`)
 * rather than by `Identity.publicHostedZone`, which fixes their TTL at 1800 and names them by
 * attribute. No default configuration set: the contact Lambda names the stack's set on every send.
 * Everything is retained if it ever leaves the stack.
 */
export class MailDomain extends Construct {
  readonly identity: EmailIdentity;

  constructor(scope: Construct, id: string, props: MailDomainProps) {
    super(scope, id);
    const { zone, dkimTokens } = props;
    if (
      dkimTokens &&
      !(dkimTokens.length === 3 && dkimTokens.every((t) => /^[a-z0-9]{32}$/.test(t)))
    ) {
      throw new Error('domain.dkimTokens must be the three 32-character Easy DKIM tokens.');
    }
    const ttl = IMPORTED_IDENTITY.recordTtl.toSeconds().toString();

    this.identity = new EmailIdentity(this, 'Identity', {
      identity: Identity.domain(zone.zoneName),
      dkimIdentity: DkimIdentity.easyDkim(IMPORTED_IDENTITY.nextSigningKeyLength),
      dkimSigning: IMPORTED_IDENTITY.dkimSigning,
      feedbackForwarding: IMPORTED_IDENTITY.feedbackForwarding,
      mailFromDomain: `${MAIL_FROM_SUBDOMAIN}.${zone.zoneName}`,
      mailFromBehaviorOnMxFailure: IMPORTED_IDENTITY.mailFromBehaviorOnMxFailure,
    });
    // EmailIdentityProps has no removalPolicy; this sets DeletionPolicy and UpdateReplacePolicy.
    retain(this.identity);

    const dkim = [
      [this.identity.dkimDnsTokenName1, this.identity.dkimDnsTokenValue1],
      [this.identity.dkimDnsTokenName2, this.identity.dkimDnsTokenValue2],
      [this.identity.dkimDnsTokenName3, this.identity.dkimDnsTokenValue3],
    ];
    dkim.forEach(([attributeName, attributeValue], i) => {
      const token = dkimTokens?.[i];
      retain(
        new CfnRecordSet(this, `DkimRecord${i + 1}`, {
          hostedZoneId: zone.hostedZoneId,
          name: token ? `${token}._domainkey.${zone.zoneName}.` : attributeName,
          type: 'CNAME',
          ttl,
          resourceRecords: [token ? `${token}.dkim.amazonses.com` : attributeValue],
        }),
      );
    });

    const mailFrom = `${MAIL_FROM_SUBDOMAIN}.${zone.zoneName}`;
    const records: RecordSet[] = [
      new MxRecord(this, 'MailFromMx', {
        zone,
        recordName: mailFrom,
        values: [
          { priority: 10, hostName: `feedback-smtp.${Stack.of(this).region}.amazonses.com` },
        ],
        ttl: IMPORTED_IDENTITY.recordTtl,
      }),
      new TxtRecord(this, 'MailFromSpf', {
        zone,
        recordName: mailFrom,
        values: ['v=spf1 include:amazonses.com ~all'],
        ttl: IMPORTED_IDENTITY.recordTtl,
      }),
      new TxtRecord(this, 'Dmarc', {
        zone,
        recordName: '_dmarc',
        values: [IMPORTED_IDENTITY.dmarcValue],
        ttl: IMPORTED_IDENTITY.recordTtl,
      }),
    ];
    records.forEach(retain);

    // The apex sends no mail, so it publishes a no-sender SPF policy. Unlike the imported records
    // it is created by this stack: RETAIN_ON_UPDATE_OR_DELETE renders DeletionPolicy
    // RetainExceptOnCreate (a failed first create rolls back and removes it) and
    // UpdateReplacePolicy Retain.
    new TxtRecord(this, 'ApexSpf', {
      zone,
      values: ['v=spf1 -all'],
      ttl: IMPORTED_IDENTITY.recordTtl,
    }).applyRemovalPolicy(RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE);
  }
}
