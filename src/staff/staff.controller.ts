import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { acceptInvitationSchema, inviteStaffSchema, staffProfileSchema, updateStaffSchema } from '../shared';
import { Public, RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { SessionService } from '../auth/session.service';
import { StaffService } from './staff.service';
import { BillingArea } from '../saas/saas.guard';

@Controller('staff')
@BillingArea('settings')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  @RequirePermissions('staff.manage')
  list() {
    return this.staff.list();
  }

  @Post('invitations')
  @RequirePermissions('staff.manage')
  invite(@Body(new ZodPipe(inviteStaffSchema)) body: z.infer<typeof inviteStaffSchema>) {
    return this.staff.invite(body);
  }

  @Delete('invitations/:id')
  @RequirePermissions('staff.manage')
  @HttpCode(200)
  async revoke(@Param('id', ParseUUIDPipe) id: string) {
    await this.staff.revokeInvitation(id);
    return { ok: true };
  }

  @Get(':id/profile')
  @RequirePermissions('staff.manage')
  profile(@Param('id', ParseUUIDPipe) id: string) {
    return this.staff.getProfile(id);
  }

  @Put(':id/profile')
  @RequirePermissions('staff.manage')
  putProfile(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(staffProfileSchema)) body: z.infer<typeof staffProfileSchema>) {
    return this.staff.putProfile(id, body);
  }

  @Patch(':id')
  @RequirePermissions('staff.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateStaffSchema)) body: z.infer<typeof updateStaffSchema>) {
    return this.staff.update(id, body);
  }
}

@Controller('invitations')
export class InvitationsController {
  constructor(
    private readonly staff: StaffService,
    private readonly sessions: SessionService,
  ) {}

  @Get(':token')
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  describe(@Param('token') token: string) {
    return this.staff.describeInvitation(token);
  }

  /** New accounts: email a 6-digit code to the invited address. */
  @Post(':token/send-code')
  @Public()
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  sendCode(@Param('token') token: string) {
    return this.staff.sendInvitationCode(token);
  }

  @Post(':token/accept')
  @Public()
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async accept(
    @Param('token') token: string,
    @Body(new ZodPipe(acceptInvitationSchema)) body: z.infer<typeof acceptInvitationSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { userId, tenantId } = await this.staff.acceptInvitation(token, body);
    const session = await this.sessions.start(res, req, userId, tenantId);
    return { tenantId, ...session };
  }
}
