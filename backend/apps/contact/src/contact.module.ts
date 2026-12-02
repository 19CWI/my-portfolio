import { S3Client } from '@aws-sdk/client-s3';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { Module } from '@nestjs/common';
import { ConsoleMailer, ConsoleMessageStore } from './adapters/console-adapters';
import { S3MessageStore } from './adapters/s3-message-store';
import { SesMailer } from './adapters/ses-mailer';
import { CONTACT_CONFIG, loadContactConfig, type ContactConfig } from './contact.config';
import { ContactController } from './contact.controller';
import { ContactService } from './contact.service';
import { MAILER, MESSAGE_STORE } from './ports';

@Module({
  controllers: [ContactController],
  providers: [
    ContactService,
    { provide: CONTACT_CONFIG, useFactory: loadContactConfig },
    {
      provide: MESSAGE_STORE,
      inject: [CONTACT_CONFIG],
      useFactory: (config: ContactConfig) =>
        config.mode === 'aws'
          ? new S3MessageStore(new S3Client({}), config.messagesBucket)
          : new ConsoleMessageStore(),
    },
    {
      provide: MAILER,
      inject: [CONTACT_CONFIG],
      useFactory: (config: ContactConfig) =>
        config.mode === 'aws'
          ? new SesMailer(new SESv2Client({}), config.senderEmail, config.sesConfigurationSet)
          : new ConsoleMailer(),
    },
  ],
})
export class ContactModule {}
