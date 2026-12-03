import { CURRENTLY_RECOMMENDED_FLAGS } from 'aws-cdk-lib/cx-api';

/**
 * The reviewed decision for every CDK feature flag that aws-cdk-lib recommends. Adopted flags are
 * grouped by the batch that enabled them; rejected flags are pinned to false with the reason.
 * infra/test/feature-flags.test.ts checks cdk.json against this record and pins each batch's exact
 * template change. Procedure: docs/superpowers/plans/2026-12-02-synth-fixture-and-feature-flags.md.
 */
export type FlagBatch = 'core' | 'used-modules' | 'unused-modules' | 'partition-literals';

export const FLAG_BATCHES: Record<FlagBatch, string[]> = {
  // Batch 1a: core flags. Zero template change; explicitStackTags needs the stack's own tags
  // (lib/portfolio-app.ts) to keep the project stack tag.
  core: [
    '@aws-cdk/core:annotationsInValidationReport',
    '@aws-cdk/core:aspectPrioritiesMutating',
    '@aws-cdk/core:cfnIncludeRejectComplexResourceUpdateCreatePolicyIntrinsics',
    '@aws-cdk/core:defaultCrossStackReferences',
    '@aws-cdk/core:explicitStackTags',
    '@aws-cdk/core:includePrefixInUniqueNameGeneration',
    '@aws-cdk/core:target-partitions',
    '@aws-cdk/core:validateAgainstDefaultRules',
    '@aws-cdk/core:validateSnapshotRemovalPolicy',
  ],
  // Batch 1b: modules the stack uses (or #10's alarms use). Zero template change.
  'used-modules': [
    '@aws-cdk/aws-cloudfront:defaultFunctionRuntimeV2_0',
    '@aws-cdk/aws-cloudfront:defaultViewerProtocolPolicyRedirectToHttps',
    '@aws-cdk/aws-cloudwatch-actions:changeLambdaPermissionLogicalIdForLambdaAction',
    '@aws-cdk/aws-iam:importedRoleStackSafeDefaultPolicyName',
    '@aws-cdk/aws-iam:importedUserAndGroupStackSafeDefaultPolicyName',
    '@aws-cdk/aws-iam:oidcRejectUnauthorizedConnections',
    '@aws-cdk/aws-lambda:createNewPoliciesWithAddToRolePolicy',
    '@aws-cdk/aws-route53-targets:userPoolDomainNameMethodWithoutCustomResource',
    '@aws-cdk/aws-s3:keepNotificationInImportedBucket',
    '@aws-cdk/aws-s3:publicAccessBlockedByDefault',
    '@aws-cdk/aws-s3:serverAccessLogsUseBucketPolicy',
    '@aws-cdk/aws-s3:setUniqueReplicationRoleName',
    '@aws-cdk/aws-sns-subscriptions:restrictSqsDescryption',
  ],
  // Batch 1c: modules the stack doesn't use. Zero template change.
  'unused-modules': [
    '@aws-cdk-containers/ecs-service-extensions:enableDefaultLogDriver',
    '@aws-cdk/aws-apigateway:authorizerChangeDeploymentLogicalId',
    '@aws-cdk/aws-apigateway:disableCloudWatchRole',
    '@aws-cdk/aws-apigateway:logGroupDestinationArnWithoutWildcard',
    '@aws-cdk/aws-apigateway:requestValidatorUniqueId',
    '@aws-cdk/aws-appsync:appSyncGraphQLAPIScopeLambdaPermission',
    '@aws-cdk/aws-appsync:useArnForSourceApiAssociationIdentifier',
    '@aws-cdk/aws-autoscaling:generateLaunchTemplateInsteadOfLaunchConfig',
    '@aws-cdk/aws-batch:defaultToAL2023',
    '@aws-cdk/aws-codedeploy:removeAlarmsFromDeploymentGroup',
    '@aws-cdk/aws-codepipeline-actions:useNewDefaultBranchForCodeCommitSource',
    '@aws-cdk/aws-codepipeline:crossAccountKeyAliasStackSafeResourceName',
    '@aws-cdk/aws-codepipeline:crossAccountKeysDefaultValueToFalse',
    '@aws-cdk/aws-codepipeline:defaultPipelineTypeToV2',
    '@aws-cdk/aws-dynamodb:resourcePolicyPerReplica',
    '@aws-cdk/aws-dynamodb:retainTableReplica',
    '@aws-cdk/aws-ec2:bastionHostUseAmazonLinux2023ByDefault',
    '@aws-cdk/aws-ec2:ebsDefaultGp3Volume',
    '@aws-cdk/aws-ec2:ec2SumTImeoutEnabled',
    '@aws-cdk/aws-ec2:launchTemplateDefaultUserData',
    '@aws-cdk/aws-ec2:requirePrivateSubnetsForEgressOnlyInternetGateway',
    '@aws-cdk/aws-ec2:restrictDefaultSecurityGroup',
    '@aws-cdk/aws-ec2:uniqueImdsv2TemplateName',
    '@aws-cdk/aws-ecs-patterns:secGroupsDisablesImplicitOpenListener',
    '@aws-cdk/aws-ecs-patterns:uniqueTargetGroupId',
    '@aws-cdk/aws-ecs:arnFormatIncludesClusterName',
    '@aws-cdk/aws-ecs:disableExplicitDeploymentControllerForCircuitBreaker',
    '@aws-cdk/aws-ecs:reduceEc2FargateCloudWatchPermissions',
    '@aws-cdk/aws-ecs:removeDefaultDeploymentAlarm',
    '@aws-cdk/aws-ecs:removeEmptyLoadBalancers',
    '@aws-cdk/aws-efs:denyAnonymousAccess',
    '@aws-cdk/aws-efs:mountTargetOrderInsensitiveLogicalId',
    '@aws-cdk/aws-eks:defaultToAL2023',
    '@aws-cdk/aws-eks:nodegroupNameAttribute',
    '@aws-cdk/aws-eks:useNativeOidcProvider',
    '@aws-cdk/aws-elasticloadbalancingV2:albDualstackWithoutPublicIpv4SecurityGroupRulesDefault',
    '@aws-cdk/aws-elasticloadbalancingv2:networkLoadBalancerWithSecurityGroupByDefault',
    '@aws-cdk/aws-elasticloadbalancingv2:usePostQuantumTlsPolicy',
    '@aws-cdk/aws-events:eventsTargetQueueSameAccount',
    '@aws-cdk/aws-events:requireEventBusPolicySid',
    '@aws-cdk/aws-kms:aliasNameRef',
    '@aws-cdk/aws-kms:applyImportedAliasPermissionsToPrincipal',
    '@aws-cdk/aws-kms:reduceCrossAccountRegionPolicyScope',
    '@aws-cdk/aws-lambda-nodejs:sdkV3ExcludeSmithyPackages',
    '@aws-cdk/aws-lambda-nodejs:useLatestRuntimeVersion',
    '@aws-cdk/aws-opensearchservice:enableOpensearchMultiAzWithStandby',
    '@aws-cdk/aws-rds:auroraClusterChangeScopeOfInstanceParameterGroupWithEachParameters',
    '@aws-cdk/aws-rds:databaseProxyUniqueResourceName',
    '@aws-cdk/aws-rds:preventRenderingDeprecatedCredentials',
    '@aws-cdk/aws-rds:setCorrectValueForDatabaseInstanceReadReplicaInstanceResourceId',
    '@aws-cdk/aws-redshift:columnId',
    '@aws-cdk/aws-route53-patterns:useDistribution',
    '@aws-cdk/aws-route53-patters:useCertificate',
    '@aws-cdk/aws-secretsmanager:useAttachedSecretResourcePolicyForSecretTargetAttachments',
    '@aws-cdk/aws-signer:signingProfileNamePassedToCfn',
    '@aws-cdk/aws-stepfunctions-tasks:enableEmrServicePolicyV2',
    '@aws-cdk/aws-stepfunctions-tasks:fixRunEcsTaskPolicy',
    '@aws-cdk/aws-stepfunctions:useDistributedMapResultWriterV2',
    '@aws-cdk/custom-resources:logApiResponseDataPropertyTrueDefault',
    '@aws-cdk/customresources:installLatestAwsSdkDefault',
    '@aws-cdk/s3-notifications:addS3TrustKeyPolicyForSnsSubscriptions',
  ],
  // Batch 2: changes the template (value-identical ARNs), released alone through Part B.
  'partition-literals': ['@aws-cdk/core:enablePartitionLiterals'],
};

export const REJECTED_FLAGS: Record<string, { value: false; reason: string }> = {
  '@aws-cdk/core:enableAdditionalMetadataCollection': {
    value: false,
    reason:
      'Expands CDK usage telemetry; no functional benefit; would modify CDKMetadata in every release.',
  },
  '@aws-cdk/aws-lambda:useCdkManagedLogGroup': {
    value: false,
    reason:
      "Adds /aws/lambda/<BucketDeployment fn> log group: already exists, and outside the execution policy's ${AppStackName}-* log-group scope.",
  },
};

/** formatChange lines each batch makes to both the production and the validation template. */
export const EXPECTED_CHANGES: Record<FlagBatch | 'rejected', string[]> = {
  core: [],
  'used-modules': [],
  'unused-modules': [],
  // arn:${AWS::Partition}:… joins become arn:aws:… literals; the resolved values are identical.
  'partition-literals': [
    '~ /Resources/ContactFunctionServiceRole191540C4/Properties/PermissionsBoundary',
    '~ /Resources/CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756CServiceRole89A01265/Properties/PermissionsBoundary',
    '~ /Resources/CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756CServiceRoleDefaultPolicy88902FDF/Properties/PolicyDocument/Statement',
    '~ /Resources/OperationalAlarmsTopicPolicyF3EB4FEC/Properties/PolicyDocument/Statement',
  ],
  rejected: [],
};

/** Recommended flags cdk.json set before this record; they're at their recommended values already. */
export const PRE_EXISTING_FLAGS = [
  '@aws-cdk/core:checkSecretUsage',
  '@aws-cdk/aws-iam:minimizePolicies',
  '@aws-cdk/aws-s3:createDefaultLoggingPolicy',
  '@aws-cdk/aws-lambda:recognizeLayerVersion',
];

export function decidedValue(flag: string): unknown {
  return flag in REJECTED_FLAGS
    ? REJECTED_FLAGS[flag].value
    : (CURRENTLY_RECOMMENDED_FLAGS as Record<string, unknown>)[flag];
}
