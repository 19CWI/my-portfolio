import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { PortfolioStack } from '../lib/portfolio-stack';
import { config, fakeBuilds } from './support';

function synthesize(stackName: string, originStage = config.originStage) {
  return Template.fromStack(
    new PortfolioStack(new App(), stackName, {
      env: { account: config.account, region: config.region },
      config: { ...config, originStage },
      ...fakeBuilds(),
    }),
  );
}

describe('operational alarms', () => {
  let template: Template;

  beforeAll(() => {
    template = synthesize('TestStack');
  });

  it('subscribes the owner to the stack alarm topic over SNS email', () => {
    template.resourceCountIs('AWS::SNS::Topic', 1);
    const topicId = template.getResourceId('AWS::SNS::Topic', {
      Properties: {
        TopicName: 'TestStack-alarms',
        KmsMasterKeyId: Match.absent(),
        DeliveryStatusLogging: Match.absent(),
      },
    });
    template.resourceCountIs('AWS::SNS::Subscription', 1);
    template.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: { Ref: 'OwnerEmail' },
      TopicArn: { Ref: topicId },
      SubscriptionRoleArn: Match.absent(),
    });
    template.hasOutput('AlarmTopicArn', { Value: { Ref: topicId } });
  });

  it('requires TLS and authorizes CloudWatch publishing from this stack', () => {
    const topicId = template.getResourceId('AWS::SNS::Topic');
    const [policy] = Object.values(template.findResources('AWS::SNS::TopicPolicy'));
    expect(policy?.Properties.Topics).toEqual([{ Ref: topicId }]);
    expect(policy.Properties.PolicyDocument.Statement).toEqual([
      expect.objectContaining({
        Effect: 'Deny',
        Principal: '*',
        Action: 'sns:Publish',
        Resource: { Ref: topicId },
        Condition: { Bool: { 'aws:SecureTransport': 'false' } },
      }),
      expect.objectContaining({
        Effect: 'Allow',
        Principal: { Service: 'cloudwatch.amazonaws.com' },
        Action: 'sns:Publish',
        Resource: { Ref: topicId },
        Condition: {
          StringEquals: { 'aws:SourceAccount': '123456789012' },
          ArnLike: {
            'aws:SourceArn': {
              'Fn::Join': [
                '',
                [
                  'arn:',
                  { Ref: 'AWS::Partition' },
                  ':cloudwatch:us-east-1:123456789012:alarm:TestStack-*',
                ],
              ],
            },
          },
        },
      }),
    ]);
  });

  it('uses the agreed metrics, thresholds and actions on all seven alarms', () => {
    const cases = [
      ['contact-errors', 'AWS/Lambda', 'Errors', 'Sum', 1, 1],
      ['contact-throttles', 'AWS/Lambda', 'Throttles', 'Sum', 1, 1],
      [
        'owner-notification-failures',
        'Portfolio/TestStack',
        'OwnerNotificationFailures',
        'Sum',
        1,
        1,
      ],
      ['site-5xx-rate', 'AWS/CloudFront', '5xxErrorRate', 'Average', 5, 2],
      ['waf-blocks', 'AWS/WAFV2', 'BlockedRequests', 'Sum', 100, 1],
      ['ses-bounces', 'AWS/SES', 'Bounce', 'Sum', 1, 1],
      ['ses-complaints', 'AWS/SES', 'Complaint', 'Sum', 1, 1],
    ] as const;
    const topicId = template.getResourceId('AWS::SNS::Topic');
    template.resourceCountIs('AWS::CloudWatch::Alarm', cases.length);
    for (const [name, namespace, metric, statistic, threshold, periods] of cases) {
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: `TestStack-${name}`,
        Namespace: namespace,
        MetricName: metric,
        Statistic: statistic,
        Threshold: threshold,
        EvaluationPeriods: periods,
        DatapointsToAlarm: periods,
        Period: 300,
        ComparisonOperator: 'GreaterThanOrEqualToThreshold',
        TreatMissingData: 'notBreaching',
        AlarmActions: [{ Ref: topicId }],
        OKActions: [{ Ref: topicId }],
      });
    }
  });

  it('watches the CloudFront and WAF aggregate dimension shapes', () => {
    const distributionId = template.getResourceId('AWS::CloudFront::Distribution');
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'TestStack-site-5xx-rate',
      Dimensions: [
        { Name: 'DistributionId', Value: { Ref: distributionId } },
        { Name: 'Region', Value: 'Global' },
      ],
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'TestStack-waf-blocks',
      Dimensions: [
        { Name: 'Rule', Value: 'ALL' },
        { Name: 'WebACL', Value: 'TestStack-contact' },
      ],
    });
  });

  it('watches bounce and complaint metrics under the contact configuration set', () => {
    for (const name of ['TestStack-ses-bounces', 'TestStack-ses-complaints']) {
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: name,
        Dimensions: [{ Name: 'ses:configuration-set', Value: 'TestStack-contact-mail' }],
      });
    }
  });

  it('derives the alarm, topic and WAF names for the validation stack', () => {
    const stackName = 'PortfolioSecurityValidationStack';
    const validation = synthesize(stackName);
    validation.hasResourceProperties('AWS::SNS::Topic', { TopicName: `${stackName}-alarms` });
    const alarms = Object.values(validation.findResources('AWS::CloudWatch::Alarm'));
    expect(alarms).toHaveLength(7);
    for (const alarm of alarms)
      expect(alarm.Properties.AlarmName).toMatch(new RegExp(`^${stackName}-`));
    validation.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: `${stackName}-waf-blocks`,
      Dimensions: [
        { Name: 'Rule', Value: 'ALL' },
        { Name: 'WebACL', Value: `${stackName}-contact` },
      ],
    });
  });

  it('omits only the WAF alarm in the legacy origin stage', () => {
    const legacy = synthesize('LegacyStack', 'legacy');
    legacy.resourceCountIs('AWS::CloudWatch::Alarm', 6);
    const alarms = Object.values(legacy.findResources('AWS::CloudWatch::Alarm'));
    expect(alarms.map((alarm) => alarm.Properties.AlarmName)).not.toContain(
      'LegacyStack-waf-blocks',
    );
  });
});
