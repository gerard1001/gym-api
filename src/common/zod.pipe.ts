import { ArgumentMetadata, BadRequestException, PipeTransform } from '@nestjs/common';
import type { ZodTypeAny, z } from 'zod';
import { requestContext } from './request-context';

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Validates and transforms input with a shared Zod schema. Errors are returned per field.
 * PATCH bodies must change something: a body with no field the schema knows (empty, or only
 * misspelt/unknown keys) is rejected with 400 NOTHING_TO_UPDATE instead of silently doing nothing.
 */
export class ZodPipe<S extends ZodTypeAny> implements PipeTransform<unknown, z.infer<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown, metadata?: ArgumentMetadata): z.infer<S> {
    const result = this.schema.safeParse(value ?? {});
    if (!result.success) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of result.error.issues) {
        const key = issue.path.join('.') || '_';
        if (!fieldErrors[key]) fieldErrors[key] = issue.message;
      }
      throw new BadRequestException({
        code: 'VALIDATION_FAILED',
        message: 'Please correct the highlighted fields',
        fieldErrors,
      });
    }

    if (metadata?.type === 'body' && requestContext.getStore()?.method === 'PATCH' && isPlainObject(result.data)) {
      const raw = isPlainObject(value) ? value : {};
      // Only fields the client actually sent count — not schema defaults.
      const sent = Object.keys(result.data).filter((k) => k in raw && result.data[k] !== undefined);
      if (!sent.length) {
        const ignored = Object.keys(raw);
        throw new BadRequestException({
          code: 'NOTHING_TO_UPDATE',
          message: ignored.length
            ? `None of these fields can be changed here: ${ignored.join(', ')}`
            : 'Send at least one field to change',
          ...(ignored.length ? { ignoredFields: ignored } : {}),
        });
      }
    }
    return result.data;
  }
}
