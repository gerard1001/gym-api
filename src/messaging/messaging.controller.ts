import { Body, Controller, ForbiddenException, NotFoundException, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { memberConsentSchema, messageListQuerySchema, sendMemberMessageSchema, testMessageSchema } from '../shared';
import { Public, RequirePermissions, Webhook } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { config } from '../common/config';
import { MessagingService } from './messaging.service';
import { validTwilioSignature } from './providers';
import { BillingArea } from '../saas/saas.guard';

@Controller()
@BillingArea('messaging')
export class MessagingController {
  constructor(private readonly messaging: MessagingService) {}

  /** Which channels work, sandbox, callbacks, today's count vs the daily limit. */
  @Get('messaging/status')
  @RequirePermissions('members.view')
  status() {
    return this.messaging.status();
  }

  /** Send to any number to check the setup. */
  @Post('messaging/test')
  @RequirePermissions('settings.manage')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  test(@Body(new ZodPipe(testMessageSchema)) body: z.infer<typeof testMessageSchema>) {
    return this.messaging.test(body);
  }

  @Get('messages')
  @RequirePermissions('members.view')
  list(@Query(new ZodPipe(messageListQuerySchema)) q: z.infer<typeof messageListQuerySchema>) {
    return this.messaging.list(q);
  }

  @Get('messages/:id')
  @RequirePermissions('members.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.messaging.get(id);
  }

  /** Send an `Idempotency-Key` header so a double click sends once. */
  @Post('members/:id/messages')
  @RequirePermissions('messages.send')
  send(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(sendMemberMessageSchema)) body: z.infer<typeof sendMemberMessageSchema>,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.messaging.sendToMember(id, body, key);
  }

  @Get('members/:id/consents')
  @RequirePermissions('members.view')
  consents(@Param('id', ParseUUIDPipe) id: string) {
    return this.messaging.consents(id);
  }

  @Put('members/:id/consents')
  @RequirePermissions('members.edit')
  setConsent(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(memberConsentSchema)) body: z.infer<typeof memberConsentSchema>) {
    return this.messaging.setConsent(id, body);
  }
}

/**
 * Twilio callbacks. Public but signature-checked against the URL Twilio called
 * (PUBLIC_API_URL + path), so they only work when PUBLIC_API_URL is set.
 */
@Controller('webhooks/twilio')
@Public()
@Webhook()
export class TwilioWebhooksController {
  constructor(private readonly messaging: MessagingService) {}

  private verify(req: Request, signature: string | undefined) {
    const params = Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
    if (!config.publicApiUrl || !validTwilioSignature(signature, `${config.publicApiUrl}${req.originalUrl}`, params)) {
      throw new ForbiddenException({ code: 'BAD_SIGNATURE', message: 'Invalid signature' });
    }
    return params;
  }

  /** Delivery status (set as StatusCallback on each message). */
  @Post('status')
  @HttpCode(204)
  async status(@Req() req: Request, @Headers('x-twilio-signature') signature?: string) {
    await this.messaging.onStatus(this.verify(req, signature));
  }

  /** Messages members send to our number (set as the "incoming message" webhook in Twilio). */
  @Post('inbound')
  @HttpCode(200)
  async inbound(@Req() req: Request, @Res() res: Response, @Headers('x-twilio-signature') signature?: string) {
    await this.messaging.onInbound(this.verify(req, signature));
    res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  }
}

/** Images attached to messages, fetched by WhatsApp. Public by unguessable token, for one hour. */
@Controller('media')
@Public()
export class MediaController {
  constructor(private readonly messaging: MessagingService) {}

  @Get(':token')
  async get(@Param('token') token: string, @Res() res: Response) {
    const m = /^[A-Za-z0-9_-]{20,64}$/.test(token) ? await this.messaging.media(token) : null;
    if (!m) throw new NotFoundException();
    res.setHeader('Content-Type', m.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(Buffer.from(m.data));
  }
}
