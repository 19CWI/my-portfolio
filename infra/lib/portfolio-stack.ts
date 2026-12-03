import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import { HttpOrigin, FunctionUrlOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { OriginProtocolPolicy } from 'aws-cdk-lib/aws-cloudfront';
import { FunctionUrlAuthType } from 'aws-cdk-lib/aws-lambda';
import { HttpMethod } from 'aws-cdk-lib/aws-apigatewayv2';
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
import { ServicesApi } from './constructs/services-api';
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
    const legacyApi = config.originStage === 'signed' ? undefined : new ServicesApi(this, 'Api');
    legacyApi?.addLambdaRoute('Contact', '/api/contact', [HttpMethod.POST], contact.fn);
    const signedOrigin = config.originStage !== 'legacy';
    if (signedOrigin && this.region !== 'us-east-1') {
      throw new Error('CloudFront WAF ACLs require us-east-1');
    }
    const contactOrigin =
      legacyApi && !signedOrigin
        ? new HttpOrigin(legacyApi.originDomainName, {
            protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
          })
        : FunctionUrlOrigin.withOriginAccessControl(
            contact.fn.addFunctionUrl({ authType: FunctionUrlAuthType.AWS_IAM }),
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
      signedOrigin,
      domainNames,
      certificate,
      // Mirrors the client router's index redirect (frontend/src/router.tsx).
      homePath: '/about',
    });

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
      webAclName: site.webAcl?.name,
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
    new CfnOutput(this, 'AlarmTopicArn', { value: alarms.topic.topicArn });
    if (legacyApi) new CfnOutput(this, 'ApiEndpoint', { value: legacyApi.api.apiEndpoint });
  }
}
