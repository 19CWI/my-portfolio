import { Stack } from 'aws-cdk-lib';
import { HttpApi, HttpStage, type HttpMethod } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import type { IFunction } from 'aws-cdk-lib/aws-lambda';
import { Construct } from 'constructs';

export interface ServicesApiProps {
  throttle: { rateLimit: number; burstLimit: number };
}

/**
 * One HTTP API (API Gateway v2) fronting every Lambda microservice. It is reached through
 * CloudFront at /api/* (same origin as the site, so no CORS). Each service adds its own routes.
 */
export class ServicesApi extends Construct {
  readonly api: HttpApi;
  /** Host name to use as a CloudFront origin. */
  readonly originDomainName: string;

  constructor(scope: Construct, id: string, props: ServicesApiProps) {
    super(scope, id);

    this.api = new HttpApi(this, 'HttpApi', {
      description: 'Portfolio microservices (served via CloudFront /api/*)',
      createDefaultStage: false,
    });

    new HttpStage(this, 'DefaultStage', {
      httpApi: this.api,
      stageName: '$default',
      autoDeploy: true,
      // Account-wide per-stage throttle: cheap abuse protection for a low-traffic site.
      // Per-IP limiting needs AWS WAF (see ROADMAP.md).
      throttle: props.throttle,
    });

    this.originDomainName = `${this.api.apiId}.execute-api.${Stack.of(this).region}.amazonaws.com`;
  }

  /** Routes `path` (e.g. "/api/contact") to a Lambda function. */
  addLambdaRoute(id: string, path: string, methods: HttpMethod[], fn: IFunction): void {
    this.api.addRoutes({
      path,
      methods,
      integration: new HttpLambdaIntegration(`${id}Integration`, fn),
    });
  }
}
