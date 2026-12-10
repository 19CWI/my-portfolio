import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Context, LambdaFunctionURLEventWithIAMAuthorizer } from 'aws-lambda';
import { createHash } from 'node:crypto';
import { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const valid = {
  name: 'Zoë',
  email: 'zoe@example.com',
  subject: 'Portfolio',
  message: 'Bonjour, votre portfolio est très réussi 🌿',
};
const sourceIp = '192.0.2.25';
const userAgent = 'contact-url-test';
const path = '/api/contact';

function event(body: string): LambdaFunctionURLEventWithIAMAuthorizer {
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: path,
    rawQueryString: '',
    headers: {
      'content-type': 'application/json',
      'user-agent': userAgent,
      'x-amz-content-sha256': createHash('sha256').update(body, 'utf8').digest('hex'),
    },
    requestContext: {
      accountId: '123456789012',
      apiId: 'fixture',
      authorizer: {
        iam: {
          accessKey: 'EXAMPLE',
          accountId: '123456789012',
          callerId: 'EXAMPLE',
          cognitoIdentity: null,
          principalOrgId: 'o-example',
          userArn: 'arn:aws:iam::123456789012:role/fixture',
          userId: 'EXAMPLE',
        },
      },
      domainName: 'fixture.lambda-url.us-east-1.on.aws',
      domainPrefix: 'fixture',
      http: { method: 'POST', path, protocol: 'HTTP/1.1', sourceIp, userAgent },
      requestId: 'fixture-request',
      routeKey: '$default',
      stage: '$default',
      time: '01/Dec/2026:00:00:00 +0000',
      timeEpoch: 1796083200000,
    },
    body,
    isBase64Encoded: false,
  };
}

const context: Context = {
  callbackWaitsForEmptyEventLoop: false,
  functionName: 'contact',
  functionVersion: '$LATEST',
  invokedFunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:contact',
  memoryLimitInMB: '128',
  awsRequestId: 'fixture-request',
  logGroupName: '/aws/lambda/contact',
  logStreamName: 'fixture-stream',
  getRemainingTimeInMillis: () => 10_000,
  done: () => undefined,
  fail: () => undefined,
  succeed: () => undefined,
};

describe('contact Lambda Function URL', () => {
  const sendS3 = vi.spyOn(S3Client.prototype, 'send').mockImplementation(async () => ({
    $metadata: {},
  }));
  const sendSes = vi.spyOn(SESv2Client.prototype, 'send').mockImplementation(async () => ({
    $metadata: {},
  }));
  const create = vi.spyOn(NestFactory, 'create');
  const listen = vi.spyOn(Server.prototype, 'listen');
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  let handler: typeof import('./main.js').handler;

  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', 'contact');
    vi.stubEnv('MESSAGES_BUCKET', 'fixture-bucket');
    vi.stubEnv('OWNER_EMAIL', 'owner@example.com');
    vi.stubEnv('SENDER_EMAIL', 'sender@example.com');
    vi.stubEnv('SES_CONFIGURATION_SET', 'fixture-config-set');
    vi.stubEnv('AUTO_REPLY_ENABLED', 'true');
    ({ handler } = await import('./main.js'));
  });

  afterAll(async () => {
    const apps = await Promise.all(create.mock.results.map(({ value }) => value));
    await Promise.all(apps.map((app) => app.close()));
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    sendS3.mockClear();
    sendSes.mockClear();
    warn.mockClear();
  });

  it('exports a promise handler that the Node.js 24 runtime accepts', () => {
    // Lambda on Node.js 24 refuses to start a handler that declares a third (callback) parameter.
    expect(handler.length).toBeLessThanOrEqual(2);
  });

  it('accepts a UTF-8 Function URL request without starting a local listener', async () => {
    const response = await handler(event(JSON.stringify(valid)), context);

    expect(listen).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(200);
    const result = JSON.parse(response.body ?? '');
    expect(result).toEqual({ ok: true, id: expect.any(String) });

    expect(sendS3).toHaveBeenCalledTimes(1);
    const archived = sendS3.mock.calls[0][0] as unknown as PutObjectCommand;
    expect(archived).toBeInstanceOf(PutObjectCommand);
    expect(archived.input.Bucket).toBe('fixture-bucket');
    expect(JSON.parse(archived.input.Body as string)).toEqual({
      ...valid,
      id: result.id,
      receivedAt: expect.any(String),
    });

    expect(sendSes).toHaveBeenCalledTimes(1);
    const notification = sendSes.mock.calls[0][0] as unknown as SendEmailCommand;
    expect(notification).toBeInstanceOf(SendEmailCommand);
    expect(notification.input).toMatchObject({
      Destination: { ToAddresses: ['owner@example.com'] },
      ReplyToAddresses: [valid.email],
      ConfigurationSetName: 'fixture-config-set',
    });
  });

  it("rejects backend CD's smoke request without storing or sending anything", async () => {
    // scripts/backend-deploy.mjs smoke-tests each version with this body and promotes it only on
    // this validation rejection (assertSmoke): any other 400 fails the deploy.
    const response = await handler(event('{}'), context);

    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body as string);
    expect(body).toMatchObject({ ok: false, message: 'Validation failed' });
    for (const field of ['name', 'email', 'message']) {
      expect(body.fieldErrors[field]).toEqual(expect.arrayContaining([expect.any(String)]));
    }
    expect(sendS3).not.toHaveBeenCalled();
    expect(sendSes).not.toHaveBeenCalled();
  });

  it('discards honeypot requests without logging visitor metadata', async () => {
    const response = await handler(event(JSON.stringify({ ...valid, website: 'spam' })), context);

    expect(response.statusCode).toBe(200);
    expect(sendS3).not.toHaveBeenCalled();
    expect(sendSes).not.toHaveBeenCalled();
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toContain('Honeypot');
    expect(logged).not.toContain(sourceIp);
    expect(logged).not.toContain(userAgent);
  });
});
