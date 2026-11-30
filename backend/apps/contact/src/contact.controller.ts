import { Body, Controller, Headers, HttpCode, HttpStatus, Ip, Post } from '@nestjs/common';
import type { ContactRequest, ContactResponse } from '@portfolio/shared';
import { ContactValidationPipe } from './contact-validation.pipe';
import { ContactService } from './contact.service';

/** POST /api/contact */
@Controller('contact')
export class ContactController {
  constructor(private readonly contact: ContactService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async submit(
    @Body(ContactValidationPipe) body: ContactRequest,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ): Promise<ContactResponse> {
    const { id } = await this.contact.submit(body, { sourceIp: ip, userAgent });
    // Honeypot submissions get an identical response so bots can't tell they were filtered.
    return { ok: true, id };
  }
}
