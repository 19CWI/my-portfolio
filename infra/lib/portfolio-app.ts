import { type App, DefaultStackSynthesizer, PermissionsBoundary, Tags } from 'aws-cdk-lib';
import { loadConfig } from './config';
import { PortfolioStack } from './portfolio-stack';

/**
 * Adds the portfolio stack to `app` exactly as the CDK CLI synthesizes it (bin/app.ts), so tests
 * can synthesize the real wiring. Reads PORTFOLIO_VALIDATION and PORTFOLIO_BOOTSTRAP_QUALIFIER;
 * loading the repo-root .env stays in bin/app.ts.
 */
export function definePortfolioApp(
  app: App,
  builds: { siteDistPath: string; contactCodePath: string },
): PortfolioStack {
  const validation = process.env.PORTFOLIO_VALIDATION === 'true';
  const config = { ...loadConfig(app), ...(validation ? { domain: null } : {}) };
  const env = { account: config.account, region: config.region };
  const qualifier =
    process.env.PORTFOLIO_BOOTSTRAP_QUALIFIER || (validation ? 'portval' : 'portfolio');
  if (!/^[a-z0-9]{1,10}$/.test(qualifier) || (validation && qualifier === 'portfolio')) {
    throw new Error(
      'Use an alphanumeric CDK qualifier of up to 10 characters, distinct for validation.',
    );
  }

  const stack = new PortfolioStack(
    app,
    validation ? 'PortfolioSecurityValidationStack' : 'PortfolioStack',
    {
      env,
      permissionsBoundary: PermissionsBoundary.fromName(
        'portfolio-' + qualifier + '-workload-boundary',
      ),
      synthesizer: new DefaultStackSynthesizer({
        qualifier,
        deployRoleArn:
          'arn:${AWS::Partition}:iam::${AWS::AccountId}:role/portfolio-${Qualifier}-prepare-${AWS::Region}',
        useLookupRoleForStackOperations: false,
      }),
      description: 'Portfolio SPA (S3 + CloudFront OAC) and Lambda microservices',
      // Stack-level tag, which CloudFormation propagates; with @aws-cdk/core:explicitStackTags,
      // Tags.of(app) below only tags resources.
      tags: { project: 'portfolio' },
      config,
      ...builds,
    },
  );

  Tags.of(app).add('project', 'portfolio');
  return stack;
}
