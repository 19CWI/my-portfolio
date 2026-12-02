import { ArnFormat, Duration, Stack } from 'aws-cdk-lib';
import type { IDistribution } from 'aws-cdk-lib/aws-cloudfront';
import {
  Alarm,
  ComparisonOperator,
  type IMetric,
  Metric,
  TreatMissingData,
} from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import { PolicyStatement, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import type { IFunction } from 'aws-cdk-lib/aws-lambda';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import { Construct } from 'constructs';

export interface OperationalAlarmsProps {
  contactFunction: IFunction;
  ownerNotificationFailures: IMetric;
  distribution: IDistribution;
  webAclName?: string;
  mailConfigurationSetName: string;
  notificationEmail: string;
}

export class OperationalAlarms extends Construct {
  readonly topic: Topic;

  constructor(scope: Construct, id: string, props: OperationalAlarmsProps) {
    super(scope, id);
    const stack = Stack.of(this);

    this.topic = new Topic(this, 'Topic', {
      topicName: `${stack.stackName}-alarms`,
      enforceSSL: true,
    });
    this.topic.addToResourcePolicy(
      new PolicyStatement({
        principals: [new ServicePrincipal('cloudwatch.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [this.topic.topicArn],
        conditions: {
          StringEquals: { 'aws:SourceAccount': stack.account },
          ArnLike: {
            'aws:SourceArn': stack.formatArn({
              service: 'cloudwatch',
              resource: 'alarm',
              resourceName: `${stack.stackName}-*`,
              arnFormat: ArnFormat.COLON_RESOURCE_NAME,
            }),
          },
        },
      }),
    );
    this.topic.addSubscription(new EmailSubscription(props.notificationEmail));

    this.addAlarm('contact-errors', props.contactFunction.metricErrors(), 1);
    this.addAlarm('contact-throttles', props.contactFunction.metricThrottles(), 1);
    this.addAlarm('owner-notification-failures', props.ownerNotificationFailures, 1);
    const period = Duration.minutes(5);
    const siteErrors = new Metric({
      namespace: 'AWS/CloudFront',
      metricName: '5xxErrorRate',
      dimensionsMap: { DistributionId: props.distribution.distributionId, Region: 'Global' },
      statistic: 'Average',
      period,
    });
    this.addAlarm('site-5xx-rate', siteErrors, 5, 2);
    // CloudFront's whole-ACL series uses the ACL name and has no Region dimension.
    if (props.webAclName) {
      const metric = new Metric({
        namespace: 'AWS/WAFV2',
        metricName: 'BlockedRequests',
        dimensionsMap: { Rule: 'ALL', WebACL: props.webAclName },
        statistic: 'Sum',
        period,
      });
      this.addAlarm('waf-blocks', metric, 100);
    }

    for (const [name, metricName] of [
      ['ses-bounces', 'Bounce'],
      ['ses-complaints', 'Complaint'],
    ]) {
      const metric = new Metric({
        namespace: 'AWS/SES',
        metricName,
        dimensionsMap: { 'ses:configuration-set': props.mailConfigurationSetName },
        statistic: 'Sum',
        period,
      });
      this.addAlarm(name, metric, 1);
    }
  }

  private addAlarm(name: string, metric: IMetric, threshold: number, evaluationPeriods = 1): void {
    const alarm = new Alarm(this, name, {
      alarmName: `${Stack.of(this).stackName}-${name}`,
      metric,
      threshold,
      evaluationPeriods,
      datapointsToAlarm: evaluationPeriods,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });
    const action = new SnsAction(this.topic);
    alarm.addAlarmAction(action);
    alarm.addOkAction(action);
  }
}
