import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const payload =
        typeof body === 'string'
          ? { code: codeFor(status), message: body }
          : { code: codeFor(status), ...(body as object) };
      // Nest's default bodies use { statusCode, message, error } — normalise.
      delete (payload as any).statusCode;
      delete (payload as any).error;
      return res.status(status).json(payload);
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2025') {
        return res.status(404).json({ code: 'NOT_FOUND', message: 'Record not found' });
      }
      if (exception.code === 'P2002') {
        return res.status(409).json({ code: 'CONFLICT', message: 'This record already exists' });
      }
      // A database CHECK constraint (Postgres 23514) stopped invalid data. The service should have
      // caught it first, so log it — but answer as a validation error, not a crash.
      const check = /violates check constraint "([^"]+)"/.exec(exception.message);
      if (check || (exception.meta as { code?: string } | undefined)?.code === '23514') {
        this.logger.warn(`Check constraint blocked a write: ${check?.[1] ?? 'unknown'}`);
        return res.status(400).json({ code: 'RULE_VIOLATION', message: 'This change breaks a data rule and was not saved', rule: check?.[1] ?? null });
      }
    }

    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    return res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong. Please try again.' });
  }
}

function codeFor(status: number): string {
  switch (status) {
    case 400:
      return 'BAD_REQUEST';
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 429:
      return 'RATE_LIMITED';
    default:
      return 'ERROR';
  }
}
