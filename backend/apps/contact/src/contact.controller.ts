import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import type { ContactRequest, ContactResponse } from '@portfolio/shared';
import { ContactValidationPipe } from './contact-validation.pipe';
import { ContactService } from './contact.service';

/** POST /api/contact */
@Controller('contact')
export class ContactController {
  constructor(private readonly contact: ContactService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async submit(@Body(ContactValidationPipe) body: ContactRequest): Promise<ContactResponse> {
    const { id } = await this.contact.submit(body);
    // Honeypot submissions get an identical response so bots can't tell they were filtered.
    return { ok: true, id };
  }
}
