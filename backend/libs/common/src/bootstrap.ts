import type { INestApplication, Type } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configure } from '@codegenie/serverless-express';
import type { Callback, Context, Handler } from 'aws-lambda';
import { ApiExceptionFilter } from './api-exception.filter';
import { isLambda } from './env';

/** All services are served under /api (CloudFront routes /api/* to API Gateway). */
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

/**
 * Builds a Lambda handler for a Nest module. The Nest app is created once per container
 * (on the first invocation) and reused by subsequent warm invocations.
 */
export function createLambdaHandler(module: Type<unknown>): Handler {
  let server: Promise<Handler> | undefined;

  return async (event: unknown, context: Context, callback: Callback) => {
    server ??= createApp(module).then((app) =>
      configure({ app: app.getHttpAdapter().getInstance() }),
    );
    return (await server)(event, context, callback);
  };
}

/** Runs a service as a plain HTTP server for local development. */
export async function runLocally(module: Type<unknown>, port = Number(process.env.PORT ?? 3000)) {
  const app = await createApp(module);
  await app.listen(port);
  new Logger('Bootstrap').log(`Listening on http://localhost:${port}/${API_PREFIX}`);
}
