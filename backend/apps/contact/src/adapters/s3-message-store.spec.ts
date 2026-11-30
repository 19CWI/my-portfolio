import { describe, expect, it, vi } from 'vitest';
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { S3MessageStore } from './s3-message-store';

describe('S3MessageStore', () => {
  const message = {
    id: 'abc-123',
    receivedAt: '2026-11-30T18:05:09.123Z',
    name: 'Ada',
    email: 'ada@example.com',
    subject: '',
    message: 'Hello there!',
  };

  it('partitions keys by year/month and makes them unique per message', () => {
    expect(S3MessageStore.keyFor(message)).toBe(
      'messages/2026/11/2026-11-30T18-05-09-123Z-abc-123.json',
    );
  });

  it('puts one encrypted JSON object per message', async () => {
    const send = vi.fn().mockResolvedValue({});
    const store = new S3MessageStore({ send } as unknown as S3Client, 'my-bucket');

    const key = await store.save(message);

    const command = send.mock.calls[0][0] as PutObjectCommand;
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Bucket: 'my-bucket',
      Key: key,
      ContentType: 'application/json',
      ServerSideEncryption: 'AES256',
    });
    expect(JSON.parse(command.input.Body as string)).toEqual(message);
  });
});
