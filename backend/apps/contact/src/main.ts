import 'reflect-metadata';
import { createLambdaHandler, isLambda, runLocally } from '@app/common';
import { ContactModule } from './contact.module';

/**
 * Single entry for both environments:
 * - AWS Lambda invokes the exported `handler` (CDK: handler = "main.handler").
 * - Locally (`pnpm dev`), the module starts an HTTP server on 127.0.0.1:3000 by default.
 * - Production traffic reaches it through the `live` alias, which backend CD moves after a smoke test.
 */
export const handler = createLambdaHandler(ContactModule);

if (!isLambda() && process.env.NODE_ENV !== 'test') {
  void runLocally(ContactModule);
}
