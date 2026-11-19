import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { memberCodeRequestSchema, memberLanguageSchema, memberSelectSchema, memberVerifySchema, pushDeviceSchema } from '../shared';
import { Public } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { MemberAuthService } from './member-auth.service';

/**
 * Member sign-in for the app and the web: phone + 6-digit code. Apps send `X-Client: mobile`
 * and get a Bearer token (gpm_…); browsers get an httpOnly cookie.
 */
@Controller('member-auth')
@Public()
export class MemberAuthController {
  constructor(private readonly auth: MemberAuthService) {}

  @Post('code')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  code(@Body(new ZodPipe(memberCodeRequestSchema)) body: z.infer<typeof memberCodeRequestSchema>, @Req() req: Request) {
    return this.auth.requestCode(body.phone, body.channel, req.ip ?? null);
  }

  @Post('verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  verify(@Body(new ZodPipe(memberVerifySchema)) body: z.infer<typeof memberVerifySchema>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.auth.verify(body, req, res);
  }

  @Get('me')
  me(@Req() req: Request) {
    return this.auth.me(req);
  }

  /** The member's language (en | rw | fr | sw): messages from every gym they belong to use it. */
  @Patch('me')
  setLanguage(@Body(new ZodPipe(memberLanguageSchema)) body: z.infer<typeof memberLanguageSchema>, @Req() req: Request) {
    return this.auth.setLanguage(req, body.language);
  }

  /** Membership cards (all gyms) for the offline rotating QR code. */
  @Get('cards')
  cards(@Req() req: Request) {
    return this.auth.cards(req);
  }

  /** The app's Expo push token: this device gets notifications from the member's gyms. */
  @Post('push-device')
  @HttpCode(200)
  registerPush(@Body(new ZodPipe(pushDeviceSchema)) body: z.infer<typeof pushDeviceSchema>, @Req() req: Request) {
    return this.auth.registerPush(req, body);
  }

  /** No more notifications on this device (optional body {token}; else all of this session's). */
  @Delete('push-device')
  @HttpCode(200)
  unregisterPush(@Req() req: Request, @Body('token') token?: string) {
    return this.auth.unregisterPush(req, typeof token === 'string' ? token : undefined);
  }

  /** Which gym to show by default (members of several gyms). */
  @Post('select')
  @HttpCode(200)
  select(@Body(new ZodPipe(memberSelectSchema)) body: z.infer<typeof memberSelectSchema>, @Req() req: Request) {
    return this.auth.select(req, body.memberId);
  }

  @Get('sessions')
  sessions(@Req() req: Request) {
    return this.auth.sessions(req);
  }

  @Delete('sessions/:id')
  revoke(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.auth.revoke(req, id);
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.auth.logout(req, res);
  }
}
