import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { customTemplateSchema, TEMPLATE_KEYS, templateLanguageQuerySchema, templatePreviewSchema, updateBuiltinTemplateSchema, updateCustomTemplateSchema, type TemplateKey } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { notFound } from '../common/errors';
import { TemplatesService } from './templates.service';
import { BillingArea } from '../saas/saas.guard';

/** Message templates: read with members.view (for the send dialog); edit with settings.manage. */
@Controller('message-templates')
@BillingArea('messaging')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  private key(k: string): TemplateKey {
    const key = k.toUpperCase() as TemplateKey;
    if (!TEMPLATE_KEYS.includes(key) || key === 'CUSTOM') throw notFound('Template');
    return key;
  }

  @Get()
  @RequirePermissions('members.view')
  list(@Query(new ZodPipe(templateLanguageQuerySchema)) q: z.infer<typeof templateLanguageQuerySchema>) {
    return this.templates.list(q.language);
  }

  /** Filled in for a member (or with sample values). */
  @Post('preview')
  @HttpCode(200)
  @RequirePermissions('members.view')
  preview(@Body(new ZodPipe(templatePreviewSchema)) body: z.infer<typeof templatePreviewSchema>) {
    return this.templates.preview(body);
  }

  @Post()
  @RequirePermissions('settings.manage')
  createCustom(@Body(new ZodPipe(customTemplateSchema)) body: z.infer<typeof customTemplateSchema>) {
    return this.templates.createCustom(body);
  }

  @Patch('custom/:id')
  @RequirePermissions('settings.manage')
  updateCustom(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateCustomTemplateSchema)) body: z.infer<typeof updateCustomTemplateSchema>) {
    return this.templates.updateCustom(id, body);
  }

  @Delete('custom/:id')
  @HttpCode(200)
  @RequirePermissions('settings.manage')
  deleteCustom(@Param('id', ParseUUIDPipe) id: string) {
    return this.templates.deleteCustom(id);
  }

  /** Edit a built-in message: EXPIRING_SOON, EXPIRED, RECEIPT, BALANCE_DUE, WELCOME, INACTIVE, BIRTHDAY, QR_CODE. */
  @Put(':key')
  @RequirePermissions('settings.manage')
  updateBuiltin(@Param('key') key: string, @Body(new ZodPipe(updateBuiltinTemplateSchema)) body: z.infer<typeof updateBuiltinTemplateSchema>) {
    return this.templates.updateBuiltin(this.key(key), body);
  }

  /** Back to the default text (?language= for one language; without it, every language). */
  @Delete(':key')
  @HttpCode(200)
  @RequirePermissions('settings.manage')
  reset(@Param('key') key: string, @Query(new ZodPipe(templateLanguageQuerySchema)) q: z.infer<typeof templateLanguageQuerySchema>) {
    return this.templates.resetBuiltin(this.key(key), q.language);
  }
}
