import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import {
  validateContactRequest,
  type ApiErrorResponse,
  type ContactRequest,
} from '@portfolio/shared';

/** Validates the body with the same zod schema the frontend uses. */
@Injectable()
export class ContactValidationPipe implements PipeTransform<unknown, ContactRequest> {
  transform(value: unknown): ContactRequest {
    const result = validateContactRequest(value);
    if (!result.success) {
      const body: ApiErrorResponse = {
        ok: false,
        message: 'Validation failed',
        fieldErrors: result.fieldErrors,
      };
      throw new BadRequestException(body);
    }
    return result.data;
  }
}
