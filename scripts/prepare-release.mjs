import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyRelease } from './release-assembly.mjs';

export const CDK_CLI_VERSION = '2.1149.0';

export function releaseParameters(env) {
  const required = (name) => {
    const value = env[name]?.trim();
    if (!value) throw new Error('Set ' + name + ' explicitly before preparing the release.');
    return value;
  };
  const flag = (name) => {
    const value = required(name);
    if (value !== 'true' && value !== 'false') throw new Error(name + ' must be true or false.');
    return value;
  };
  const parameters = {
    OwnerEmail: required('OWNER_EMAIL'),
    SenderEmail: required('SENDER_EMAIL'),
    CreateOwnerSesIdentity: flag('CREATE_OWNER_SES_IDENTITY'),
    CreateSenderSesIdentity: flag('CREATE_SENDER_SES_IDENTITY'),
  };
  if (
    parameters.OwnerEmail.toLowerCase() === parameters.SenderEmail.toLowerCase() &&
    parameters.CreateOwnerSesIdentity === 'true' &&
    parameters.CreateSenderSesIdentity === 'true'
  ) {
    throw new Error(
      'OWNER_EMAIL and SENDER_EMAIL are the same address; set CREATE_SENDER_SES_IDENTITY=false so the identity is created once.',
    );
  }
  return parameters;
}

/** Loads the root .env (shell values take precedence), as release preparation always has. */
export function loadOperatorEnv() {
  const envFile = fileURLToPath(new URL('../.env', import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}

/** The release target: stack, account, region and bootstrap qualifier for this operator session. */
export function releaseTarget(env, { commit, run, digest }) {
  const validation = env.PORTFOLIO_VALIDATION === 'true';
  const target = {
    repository: env.PORTFOLIO_REPOSITORY || '19CWI/my-portfolio',
    commit,
    run,
    digest,
    stack: validation ? 'PortfolioSecurityValidationStack' : 'PortfolioStack',
    account: env.PORTFOLIO_AWS_ACCOUNT || env.CDK_DEFAULT_ACCOUNT,
    region: env.CDK_DEFAULT_REGION || 'us-east-1',
    qualifier: env.PORTFOLIO_BOOTSTRAP_QUALIFIER || (validation ? 'portval' : 'portfolio'),
  };
  if (!/^[0-9]{12}$/.test(target.account ?? '') || target.account === '000000000000') {
    throw new Error('Set PORTFOLIO_AWS_ACCOUNT to the independently verified AWS account ID.');
  }
  return target;
}

export function inspectChangeSet(changeSet) {
  return (changeSet.Changes ?? [])
    .map(({ ResourceChange }) => ResourceChange)
    .filter(
      (change) =>
        change?.ResourceType === 'AWS::SES::EmailIdentity' &&
        (change.Action === 'Remove' || ['True', 'Conditional'].includes(change.Replacement)),
    )
    .map((change) => change.LogicalResourceId);
}

/**
 * Verifies the downloaded release, then copies it to a temporary directory and verifies the copy.
 * CDK writes into the assembly it deploys (for example, zipped assets under .cache), so it gets
 * the copy. The download stays byte-identical for review and for later attempts.
 */
export function stageAssembly(directory, expected) {
  verifyRelease(directory, expected);
  const work = mkdtempSync(join(tmpdir(), 'portfolio-release-'));
  try {
    cpSync(directory, work, { recursive: true });
    const { path } = verifyRelease(work, expected);
    return { path, cleanup: () => rmSync(work, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}

export function requirePrepareSession(identity, target) {
  const role = 'portfolio-' + target.qualifier + '-prepare-' + target.region;
  const prefix = 'arn:aws:sts::' + target.account + ':assumed-role/' + role + '/';
  if (identity.Account !== target.account || !identity.Arn?.startsWith(prefix)) {
    throw new Error('Assume the dedicated portfolio prepare role in the target AWS account first.');
  }
}

function prepare(directory, commit, run, digest) {
  if (process.env.GITHUB_ACTIONS === 'true')
    throw new Error('Use an AWS operator session to prepare releases.');
  if (
    !directory ||
    !/^[a-f0-9]{40}$/.test(commit ?? '') ||
    !/^\d+$/.test(run ?? '') ||
    !/^[a-f0-9]{64}$/.test(digest ?? '')
  ) {
    throw new Error(
      'Usage: pnpm release:prepare <release-directory> <commit> <run-id> <assembly-sha256>',
    );
  }
  loadOperatorEnv();
  const env = process.env;
  const target = releaseTarget(env, { commit, run, digest });
  const parameters = releaseParameters(env);
  verifyRelease(directory, target);

  const cli = env.PORTFOLIO_CDK_CLI;
  if (!cli || !isAbsolute(cli))
    throw new Error(
      'Set PORTFOLIO_CDK_CLI to the absolute path of the standalone CDK CLI entry point.',
    );
  const runCdk = (args) => execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  if (runCdk(['--version']).trim().split(/\s+/)[0] !== CDK_CLI_VERSION) {
    throw new Error('Release preparation requires the reviewed CDK CLI ' + CDK_CLI_VERSION + '.');
  }
  const session = execFileSync('aws', ['sts', 'get-caller-identity', '--output', 'json'], {
    encoding: 'utf8',
  });
  requirePrepareSession(JSON.parse(session), target);
  const name = 'portfolio-' + commit.slice(0, 12) + '-' + run + '-' + randomUUID().slice(0, 8);
  const staged = stageAssembly(directory, target);
  try {
    runCdk([
      '--app',
      resolve(staged.path),
      'deploy',
      target.stack,
      '--method',
      'prepare-change-set',
      '--change-set-name',
      name,
      '--require-approval',
      'never',
      ...Object.entries(parameters).flatMap(([key, value]) => [
        '--parameters',
        target.stack + ':' + key + '=' + value,
      ]),
    ]);
  } catch (error) {
    const diagnostic = [error.stdout, error.stderr].filter(Boolean).join('\n');
    console.error(
      diagnostic
        .replaceAll(parameters.OwnerEmail, '<owner email>')
        .replaceAll(parameters.SenderEmail, '<sender email>'),
    );
    console.error('CDK did not prepare the release change set.');
    process.exitCode = 1;
    return;
  } finally {
    staged.cleanup();
  }

  const output = execFileSync(
    'aws',
    [
      'cloudformation',
      'describe-change-set',
      '--stack-name',
      target.stack,
      '--change-set-name',
      name,
      '--region',
      target.region,
      '--output',
      'json',
      '--query',
      '{ChangeSetId:ChangeSetId,Status:Status,Changes:Changes}',
    ],
    { encoding: 'utf8' },
  );
  const changeSet = JSON.parse(output);
  if (changeSet.Status !== 'CREATE_COMPLETE' || !changeSet.ChangeSetId) {
    throw new Error('No executable change set was prepared for ' + target.stack + '.');
  }
  console.log('Prepared change set: ' + changeSet.ChangeSetId);
  console.log('Commit ' + commit + ' · Run ' + run + ' · Assembly SHA-256 ' + digest);
  const identities = inspectChangeSet(changeSet);
  if (identities.length) {
    console.error(
      'Approval required before executing this change set. It removes or replaces SES identities: ' +
        identities.join(', '),
    );
    process.exitCode = 2;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    prepare(...process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
