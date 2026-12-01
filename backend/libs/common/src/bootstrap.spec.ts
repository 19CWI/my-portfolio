import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConsoleMailer,
  ConsoleMessageStore,
} from '../../../apps/contact/src/adapters/console-adapters';
import { S3MessageStore } from '../../../apps/contact/src/adapters/s3-message-store';
import { SesMailer } from '../../../apps/contact/src/adapters/ses-mailer';
import { ContactModule } from '../../../apps/contact/src/contact.module';
import { MAILER, MESSAGE_STORE } from '../../../apps/contact/src/ports';
import { runLocally } from './bootstrap';

describe('runLocally', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    { bucket: undefined, store: ConsoleMessageStore, mailer: ConsoleMailer },
    { bucket: 'fixture-bucket', store: S3MessageStore, mailer: SesMailer },
  ])('listens on IPv4 loopback with MESSAGES_BUCKET=$bucket', async ({ bucket, store, mailer }) => {
    vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', undefined);
    vi.stubEnv('OWNER_EMAIL', 'owner@example.com');
    vi.stubEnv('MESSAGES_BUCKET', bucket);
    const create = vi.spyOn(NestFactory, 'create');

    try {
      await runLocally(ContactModule, 0);

      const app = await create.mock.results[0].value;
      const server: Server = app.getHttpServer();
      expect(server.address()).toMatchObject({ address: '127.0.0.1', family: 'IPv4' });
      expect(app.get(MESSAGE_STORE)).toBeInstanceOf(store);
      expect(app.get(MAILER)).toBeInstanceOf(mailer);
    } finally {
      const app = await create.mock.results[0]?.value;
      await app?.close();
    }
  });
});
