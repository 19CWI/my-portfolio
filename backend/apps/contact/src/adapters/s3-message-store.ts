import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { MessageStore, StoredMessage } from '../ports';

/**
 * Stores each message as its own JSON object: messages/YYYY/MM/<iso-timestamp>-<id>.json.
 * One object per message means concurrent writes can never clobber each other, and the bucket's
 * versioning + RETAIN policy protect history. Read with `aws s3 cp s3://<bucket>/messages/ . --recursive`.
 */
export class S3MessageStore implements MessageStore {
  constructor(
    private readonly s3: S3Client,
    private readonly bucket: string,
  ) {}

  static keyFor(message: StoredMessage): string {
    const [year, month] = message.receivedAt.split('-');
    const stamp = message.receivedAt.replace(/[:.]/g, '-');
    return `messages/${year}/${month}/${stamp}-${message.id}.json`;
  }

  async save(message: StoredMessage): Promise<string> {
    const key = S3MessageStore.keyFor(message);
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: JSON.stringify(message, null, 2),
        ContentType: 'application/json',
        ServerSideEncryption: 'AES256',
      }),
    );
    return key;
  }
}
