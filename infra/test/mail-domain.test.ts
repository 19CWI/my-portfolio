import { Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { PublicHostedZone } from 'aws-cdk-lib/aws-route53';
import { beforeAll, describe, expect, it } from 'vitest';
import { MailDomain } from '../lib/constructs/mail-domain';

describe('MailDomain', () => {
  let template: Template;
  let identityId: string;

  beforeAll(() => {
    const stack = new Stack(undefined, 'MailStack', {
      env: { account: '123456789012', region: 'us-east-1' },
    });
    const zone = PublicHostedZone.fromPublicHostedZoneAttributes(stack, 'Zone', {
      hostedZoneId: 'Z0123456789ABCDEFGHIJ',
      zoneName: 'example.com',
    });
    new MailDomain(stack, 'Mail', { zone });
    template = Template.fromStack(stack);
    [identityId] = Object.keys(template.findResources('AWS::SES::EmailIdentity'));
  });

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

  it('retains the identity if it leaves the stack', () => {
    template.hasResource('AWS::SES::EmailIdentity', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
    });
  });

  it('declares the identity with literal properties only', () => {
    // The import template (plan Part B, B3) copies this resource alone into the live template.
    const properties = JSON.stringify(
      template.findResources('AWS::SES::EmailIdentity')[identityId].Properties,
    );
    expect(properties).not.toContain('"Ref"');
    expect(properties).not.toContain('"Fn::');
  });

  it('publishes Easy DKIM CNAMEs in the zone', () => {
    for (const n of [1, 2, 3]) {
      template.hasResourceProperties('AWS::Route53::RecordSet', {
        Type: 'CNAME',
        TTL: '1800',
        HostedZoneId: 'Z0123456789ABCDEFGHIJ',
        Name: { 'Fn::GetAtt': [identityId, `DkimDNSTokenName${n}`] },
        ResourceRecords: [{ 'Fn::GetAtt': [identityId, `DkimDNSTokenValue${n}`] }],
      });
    }
  });

  it('publishes the MAIL FROM MX and SPF records', () => {
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: 'mail.example.com.',
      Type: 'MX',
      ResourceRecords: ['10 feedback-smtp.us-east-1.amazonses.com'],
    });
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: 'mail.example.com.',
      Type: 'TXT',
      ResourceRecords: ['"v=spf1 include:amazonses.com ~all"'],
    });
  });

  it('publishes the live DMARC policy unchanged', () => {
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: '_dmarc.example.com.',
      Type: 'TXT',
      ResourceRecords: ['"v=DMARC1; p=none;"'],
    });
  });

  it('creates exactly six records', () => {
    template.resourceCountIs('AWS::Route53::RecordSet', 6);
  });
});
