import type { INestApplication, Type } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configure } from '@codegenie/serverless-express';
import type { APIGatewayProxyStructuredResultV2, Context } from 'aws-lambda';
import { ApiExceptionFilter } from './api-exception.filter';
import { isLambda } from './env';

/** All services are served under /api. */
export const API_PREFIX = 'api';

/** Shared HTTP setup for every service, applied identically in Lambda, local dev and tests. */
export function configureApp(app: INestApplication): INestApplication {
  app.setGlobalPrefix(API_PREFIX);
  app.useGlobalFilters(new ApiExceptionFilter());
  app.enableShutdownHooks();
  return app;
}

async function createApp(module: Type<unknown>): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(module, {
    bufferLogs: false,
    logger: isLambda() ? ['error', 'warn', 'log'] : undefined,
  });
  app.set('trust proxy', true);
  configureApp(app);
  await app.init();
  return app;
}

type ProxyHandler = (
  event: unknown,
  context: Context,
) => Promise<APIGatewayProxyStructuredResultV2>;

/**
 * Builds a Lambda handler for a Nest module. The Nest app is created once per container
 * (on the first invocation) and reused by subsequent warm invocations.
 *
 * The handler must stay promise-based with at most (event, context): Lambda's Node.js 24
 * runtime refuses to start a handler that declares a callback parameter.
 */
export function createLambdaHandler(module: Type<unknown>): ProxyHandler {
  let server: Promise<ProxyHandler> | undefined;

  return async (event, context) => {
    server ??= createApp(module).then((app) => {
      const proxy = configure({ app: app.getHttpAdapter().getInstance() });
      // serverless-express 5 resolves the promise itself and never uses a callback.
      return async (proxyEvent, proxyContext) =>
        (await proxy(
          proxyEvent,
          proxyContext,
          () => undefined,
        )) as APIGatewayProxyStructuredResultV2;
    });
    return (await server)(event, context);
  };
}

/** Runs a service as a plain HTTP server for local development. */
export async function runLocally(module: Type<unknown>, port = Number(process.env.PORT || 3000)) {
  const app = await createApp(module);
  await app.listen(port, '127.0.0.1');
  new Logger('Bootstrap').log(`Listening on ${await app.getUrl()}/${API_PREFIX}`);
}
