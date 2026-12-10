import { Aws, CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import { FunctionUrlOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { CfnPermission, FunctionUrlAuthType } from 'aws-cdk-lib/aws-lambda';
import { Certificate, CertificateValidation } from 'aws-cdk-lib/aws-certificatemanager';
import {
  AaaaRecord,
  ARecord,
  type IPublicHostedZone,
  PublicHostedZone,
  RecordTarget,
} from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import type { Construct } from 'constructs';
import type { PortfolioConfig } from './config';
import { ContactService } from './constructs/contact-service';
import { MailDomain } from './constructs/mail-domain';
import { OperationalAlarms } from './constructs/operational-alarms';
import { StaticSite } from './constructs/static-site';

export interface PortfolioStackProps extends StackProps {
  config: PortfolioConfig;
  /** frontend/dist */
  siteDistPath: string;
  /** backend/dist/apps/contact */
  contactCodePath: string;
}

export class PortfolioStack extends Stack {
  constructor(scope: Construct, id: string, props: PortfolioStackProps) {
    super(scope, id, props);
    const { config } = props;
    if (config.synthFixture) {
      // Marks check-only output; verifyRelease (scripts/release-assembly.mjs) refuses it.
      this.templateOptions.metadata = {
        ...this.templateOptions.metadata,
        PortfolioSynthFixture: true,
      };
    }

    const contact = new ContactService(this, 'Contact', {
      codePath: props.contactCodePath,
      messageExpiration: config.messageExpiration,
      reservedConcurrency: config.contactReservedConcurrency,
    });
    if (this.region !== 'us-east-1') {
      throw new Error('CloudFront WAF ACLs require us-east-1');
    }
    // Staged per config.contactOrigin (see ContactOrigin): the alias URL always exists, the function
    // URL until the `alias` stage, and CloudFront calls the one the stage names.
    const liveUrl = contact.live.addFunctionUrl({ authType: FunctionUrlAuthType.AWS_IAM });
    const functionUrl =
      config.contactOrigin === 'alias'
        ? undefined
        : contact.fn.addFunctionUrl({ authType: FunctionUrlAuthType.AWS_IAM });
    const contactOrigin = FunctionUrlOrigin.withOriginAccessControl(
      config.contactOrigin === 'function' ? functionUrl! : liveUrl,
    );

    // --- Optional custom domain (Route 53 + ACM, DNS-validated) -----------------------------
    let domainNames: string[] | undefined;
    let certificate: Certificate | undefined;
    let zone: IPublicHostedZone | undefined;
    if (config.domain) {
      if (this.region !== 'us-east-1') {
        throw new Error('CloudFront certificates must be in us-east-1; deploy this stack there.');
      }
      const { domainName, hostedZoneName, hostedZoneId, includeWww } = config.domain;
      if (!hostedZoneId) {
        throw new Error(
          'domain.hostedZoneId is required: set it in cdk.json or the HOSTED_ZONE_ID env var.',
        );
      }
      zone = PublicHostedZone.fromPublicHostedZoneAttributes(this, 'Zone', {
        hostedZoneId: hostedZoneId.replace(/^\/hostedzone\//, ''),
        zoneName: hostedZoneName,
      });
      domainNames = includeWww ? [domainName, `www.${domainName}`] : [domainName];
      certificate = new Certificate(this, 'Certificate', {
        domainName,
        subjectAlternativeNames: domainNames.slice(1),
        validation: CertificateValidation.fromDns(zone),
      });
      // The SES domain identity (imported from the console) and its DKIM, MAIL FROM and DMARC records.
      new MailDomain(this, 'Mail', { zone, dkimTokens: config.domain.dkimTokens });
    }

    // --- Static site ------------------------------------------------------------------------
    const site = new StaticSite(this, 'Site', {
      siteDistPath: props.siteDistPath,
      contactOrigin,
      domainNames,
      certificate,
      // Mirrors the client router's index redirect (frontend/src/router.tsx).
      homePath: '/about',
      csp: config.csp,
      accessLogs: config.accessLogs,
    });
    // The stack owns CloudFront's invoke grants instead of the origin's. The origin grants only the
    // URL it routes to, so a stage change would replace its grants after the distribution update
    // they reference: CloudFront would reach the new URL before Lambda allowed it (H1-01). Each URL
    // keeps its own grants, under fixed logical IDs, for as long as the URL exists. They target the
    // function ARN and the alias ARN (an alias's Ref), never the URL's FunctionArn attribute, whose
    // qualifier the docs don't specify.
    const originGrants = this.node
      .findAll()
      .filter(
        (child): child is CfnPermission =>
          child instanceof CfnPermission && child.principal === 'cloudfront.amazonaws.com',
      );
    if (originGrants.length !== 2) {
      throw new Error(`Expected the origin's two invoke permissions, found ${originGrants.length}`);
    }
    for (const grant of originGrants) grant.node.scope!.node.tryRemoveChild(grant.node.id);
    const grantCloudFront = (name: string, functionName: string) => {
      const common = {
        principal: 'cloudfront.amazonaws.com',
        functionName,
        sourceArn: `arn:${Aws.PARTITION}:cloudfront::${Aws.ACCOUNT_ID}:distribution/${site.distribution.distributionId}`,
      };
      new CfnPermission(this, name + 'InvokeUrl', {
        ...common,
        action: 'lambda:InvokeFunctionUrl',
      });
      new CfnPermission(this, name + 'Invoke', {
        ...common,
        action: 'lambda:InvokeFunction',
        invokedViaFunctionUrl: true,
      });
    };
    grantCloudFront('ContactLiveCloudFront', contact.live.functionArn);
    if (functionUrl) grantCloudFront('ContactFunctionCloudFront', contact.fn.functionArn);

    if (zone && domainNames) {
      const target = RecordTarget.fromAlias(new CloudFrontTarget(site.distribution));
      domainNames.forEach((name, i) => {
        new ARecord(this, `AliasA${i}`, { zone: zone!, recordName: name, target });
        new AaaaRecord(this, `AliasAAAA${i}`, { zone: zone!, recordName: name, target });
      });
    }

    const alarms = new OperationalAlarms(this, 'OperationalAlarms', {
      contactFunction: contact.fn,
      ownerNotificationFailures: contact.ownerNotificationFailures,
      distribution: site.distribution,
      webAclName: site.webAclName,
      mailConfigurationSetName: contact.mailConfigurationSetName,
      notificationEmail: contact.ownerEmail,
    });

    // --- Outputs (used by scripts/assets-sync.mjs and CI) -------------------------------------
    new CfnOutput(this, 'SiteUrl', {
      value: domainNames
        ? `https://${domainNames[0]}`
        : `https://${site.distribution.distributionDomainName}`,
    });
    new CfnOutput(this, 'DistributionId', { value: site.distribution.distributionId });
    new CfnOutput(this, 'SiteBucketName', { value: site.bucket.bucketName });
    new CfnOutput(this, 'MessagesBucketName', { value: contact.messagesBucket.bucketName });
    new CfnOutput(this, 'ContactFunctionName', { value: contact.fn.functionName });
    // Backend CD writes only once CloudFront calls the alias: before that, $LATEST serves (H2-01).
    new CfnOutput(this, 'ContactOrigin', { value: config.contactOrigin });
    new CfnOutput(this, 'AccessLogBucketName', { value: site.accessLogs.bucket.bucketName });
    new CfnOutput(this, 'AlarmTopicArn', { value: alarms.topic.topicArn });
  }
}
