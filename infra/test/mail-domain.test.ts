import { Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { PublicHostedZone } from 'aws-cdk-lib/aws-route53';
import { describe, expect, it } from 'vitest';
import { MailDomain, type MailDomainProps } from '../lib/constructs/mail-domain';

const tokens = [
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1',
  'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2',
  'ccccccccccccccccccccccccccccccc3',
];

function synth(props: Omit<MailDomainProps, 'zone'> = { dkimTokens: tokens }) {
  const stack = new Stack(undefined, 'MailStack', {
    env: { account: '123456789012', region: 'us-east-1' },
  });
  const zone = PublicHostedZone.fromPublicHostedZoneAttributes(stack, 'Zone', {
    hostedZoneId: 'Z0123456789ABCDEFGHIJ',
    zoneName: 'example.com',
  });
  new MailDomain(stack, 'Mail', { zone, ...props });
  return Template.fromStack(stack);
}

const record = (Name: string, Type: string, ResourceRecords: string[]) => ({
  HostedZoneId: 'Z0123456789ABCDEFGHIJ',
  Name,
  Type,
  TTL: '300',
  ResourceRecords,
});

describe('MailDomain', () => {
  const template = synth();

  it('declares the zone domain identity with the attributes of the imported identity', () => {
    template.resourceCountIs('AWS::SES::EmailIdentity', 1);
    template.hasResourceProperties('AWS::SES::EmailIdentity', {
      EmailIdentity: 'example.com',
      DkimAttributes: { SigningEnabled: true },
      DkimSigningAttributes: { NextSigningKeyLength: 'RSA_2048_BIT' },
      FeedbackAttributes: { EmailForwardingEnabled: true },
      MailFromAttributes: {
        MailFromDomain: 'mail.example.com',
        BehaviorOnMxFailure: 'USE_DEFAULT_VALUE',
      },
      ConfigurationSetAttributes: Match.absent(),
    });
  });

  it('retains the identity and the records if they leave the stack', () => {
    template.hasResource('AWS::SES::EmailIdentity', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
    });
    const records = template.findResources('AWS::Route53::RecordSet');
    for (const [id, resource] of Object.entries(records)) {
      if (id.startsWith('MailApexSpf')) continue;
      expect(resource).toMatchObject({ DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' });
    }
    const apex = Object.entries(records).filter(([id]) => id.startsWith('MailApexSpf'));
    expect(apex).toHaveLength(1);
    expect(apex[0][1]).toMatchObject({
      DeletionPolicy: 'RetainExceptOnCreate',
      UpdateReplacePolicy: 'Retain',
    });
  });

  it('declares every resource with literal properties only', () => {
    // The import template (plan Part B, B3) copies these eight resources into the live template.
    const resources = [
      ...Object.values(template.findResources('AWS::SES::EmailIdentity')),
      ...Object.values(template.findResources('AWS::Route53::RecordSet')),
    ];
    expect(resources).toHaveLength(8);
    for (const resource of resources) {
      const properties = JSON.stringify(resource.Properties);
      expect(properties).not.toContain('"Ref"');
      expect(properties).not.toContain('"Fn::');
    }
  });

  it('publishes the Easy DKIM CNAMEs of the configured tokens', () => {
    for (const token of tokens) {
      template.hasResourceProperties(
        'AWS::Route53::RecordSet',
        record(`${token}._domainkey.example.com.`, 'CNAME', [`${token}.dkim.amazonses.com`]),
      );
    }
  });

  it('publishes the MAIL FROM MX and SPF records', () => {
    template.hasResourceProperties(
      'AWS::Route53::RecordSet',
      record('mail.example.com.', 'MX', ['10 feedback-smtp.us-east-1.amazonses.com']),
    );
    template.hasResourceProperties(
      'AWS::Route53::RecordSet',
      record('mail.example.com.', 'TXT', ['"v=spf1 include:amazonses.com ~all"']),
    );
  });

  it('publishes the no-sender SPF record at the apex', () => {
    template.hasResourceProperties(
      'AWS::Route53::RecordSet',
      record('example.com.', 'TXT', ['"v=spf1 -all"']),
    );
  });

  it('publishes the live DMARC policy unchanged', () => {
    template.hasResourceProperties(
      'AWS::Route53::RecordSet',
      record('_dmarc.example.com.', 'TXT', ['"v=DMARC1; p=none;"']),
    );
  });

  it('creates exactly seven records', () => {
    template.resourceCountIs('AWS::Route53::RecordSet', 7);
  });

  it.each([
    [['abc']],
    [[tokens[0], tokens[1]]],
    [[tokens[0], tokens[1], 'NOT-A-TOKEN-NOT-A-TOKEN-NOT-A-TO']],
  ])('rejects the DKIM tokens %j', (dkimTokens) => {
    expect(() => synth({ dkimTokens })).toThrow(/dkimTokens/);
  });
});

describe('MailDomain for a new identity', () => {
  const template = synth({});

  it('takes the DKIM CNAMEs from a new identity when no tokens are configured', () => {
    const [identityId] = Object.keys(template.findResources('AWS::SES::EmailIdentity'));
    for (const n of [1, 2, 3]) {
      template.hasResourceProperties('AWS::Route53::RecordSet', {
        Type: 'CNAME',
        TTL: '300',
        Name: { 'Fn::GetAtt': [identityId, `DkimDNSTokenName${n}`] },
        ResourceRecords: [{ 'Fn::GetAtt': [identityId, `DkimDNSTokenValue${n}`] }],
      });
    }
    template.resourceCountIs('AWS::Route53::RecordSet', 7);
  });
});
