import { CfnOutput, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import {
  OidcProviderNative,
  PolicyStatement,
  Role,
  WebIdentityPrincipal,
  type IOidcProvider,
} from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';

export interface GithubOidcStackProps extends StackProps {
  /** "owner/repo" */
  githubRepo: string;
  /** Reuse an existing token.actions.githubusercontent.com provider (only one is allowed per account). */
  existingProviderArn?: string;
  /** Git ref allowed to deploy. */
  branch?: string;
}

/**
 * Lets GitHub Actions deploy without long-lived AWS keys. The role can only assume the CDK
 * bootstrap roles (which perform the actual deployment), and only from the given repo + branch.
 * Deploy once manually: `pnpm --filter @portfolio/infra deploy:oidc`, then set the output
 * role ARN as the AWS_DEPLOY_ROLE_ARN secret in GitHub.
 */
export class GithubOidcStack extends Stack {
  constructor(scope: Construct, id: string, props: GithubOidcStackProps) {
    super(scope, id, props);
    const issuer = 'token.actions.githubusercontent.com';

    const provider: IOidcProvider = props.existingProviderArn
      ? OidcProviderNative.fromOidcProviderArn(this, 'GithubProvider', props.existingProviderArn)
      : new OidcProviderNative(this, 'GithubProvider', {
          url: `https://${issuer}`,
          clientIds: ['sts.amazonaws.com'],
        });

    const role = new Role(this, 'DeployRole', {
      description: `GitHub Actions deploy role for ${props.githubRepo}`,
      maxSessionDuration: Duration.hours(1),
      assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, {
        StringEquals: { [`${issuer}:aud`]: 'sts.amazonaws.com' },
        StringLike: {
          [`${issuer}:sub`]: `repo:${props.githubRepo}:ref:refs/heads/${props.branch ?? 'main'}`,
        },
      }),
    });

    role.addToPolicy(
      new PolicyStatement({
        sid: 'AssumeCdkBootstrapRoles',
        actions: ['sts:AssumeRole'],
        resources: [`arn:aws:iam::${this.account}:role/cdk-*`],
      }),
    );

    new CfnOutput(this, 'DeployRoleArn', { value: role.roleArn });
  }
}
