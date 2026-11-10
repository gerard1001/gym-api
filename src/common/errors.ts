import { HttpException, HttpStatus } from '@nestjs/common';

/** Business-rule error with a stable machine-readable code and a message fit for staff. */
export class AppError extends HttpException {
  constructor(code: string, message: string, status = HttpStatus.BAD_REQUEST, extra: Record<string, unknown> = {}) {
    super({ code, message, ...extra }, status);
  }
}

export const notFound = (what: string) => new AppError('NOT_FOUND', `${what} not found`, HttpStatus.NOT_FOUND);
