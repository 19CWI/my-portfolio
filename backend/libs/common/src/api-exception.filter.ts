import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { ApiErrorResponse } from '@portfolio/shared';
import type { Response } from 'express';

/**
 * Normalizes every error into the shared `ApiErrorResponse` shape. Unknown errors are logged and
 * returned as a generic 500 so internals never leak to clients.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const payload: ApiErrorResponse =
        typeof body === 'object' && body !== null && 'ok' in body
          ? (body as ApiErrorResponse)
          : { ok: false, message: exception.message };
      res.status(status).json(payload);
      return;
    }

    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    const payload: ApiErrorResponse = { ok: false, message: 'Internal server error' };
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(payload);
  }
}
