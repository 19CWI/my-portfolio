import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { configureApp } from '@app/common';
import request from 'supertest';
import { ContactModule } from './contact.module';
import { MAILER, MESSAGE_STORE, type Mailer, type MessageStore } from './ports';

describe('POST /api/contact', () => {
  let app: INestApplication;
  const store: MessageStore = { save: vi.fn(async () => 'messages/key.json') };
  const mailer: Mailer = { send: vi.fn(async () => undefined) };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ContactModule] })
      .overrideProvider(MESSAGE_STORE)
      .useValue(store)
      .overrideProvider(MAILER)
      .useValue(mailer)
      .compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.init();
  });

  afterAll(() => app.close());
  beforeEach(() => vi.clearAllMocks());

  const valid = { name: 'Ada', email: 'ada@example.com', message: 'Hello there, nice portfolio!' };

  it('accepts a valid submission', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/contact')
      .set('User-Agent', 'contact-test-agent')
      .send(valid)
      .expect(200);

    expect(res.body).toEqual({ ok: true, id: expect.any(String) });
    expect(store.save).toHaveBeenCalledTimes(1);
    const [stored] = vi.mocked(store.save).mock.calls[0];
    expect(stored).not.toHaveProperty('sourceIp');
    expect(stored).not.toHaveProperty('userAgent');
  });

  it('rejects an invalid submission with field errors', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/contact')
      .send({ ...valid, email: 'not-an-email', message: 'short' })
      .expect(400);

    expect(res.body).toMatchObject({ ok: false, message: 'Validation failed' });
    expect(Object.keys(res.body.fieldErrors).toSorted()).toEqual(['email', 'message']);
    expect(store.save).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('returns the same success shape for honeypot submissions', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/contact')
      .send({ ...valid, website: 'spam' })
      .expect(200);

    expect(res.body).toEqual({ ok: true, id: expect.any(String) });
    expect(store.save).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('returns 404 in the shared error shape for unknown routes', async () => {
    const res = await request(app.getHttpServer()).get('/api/nope').expect(404);
    expect(res.body.ok).toBe(false);
  });
});
