import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { z } from 'zod';
import { enterSupportSchema } from '../shared';
import { PlatformAdminOnly } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { AuthService } from './auth.service';
import { SupportService } from './support.service';

/**
 * GymPin support: a platform admin opens any gym's app (not a deleted one) in their own session,
 * with the owner's permissions but no staff membership. MeResponse.support says it is on.
 * A suspended or archived gym opens read only. A visit ends by itself after SUPPORT_HOURS.
 */
@Controller('admin')
@PlatformAdminOnly()
export class SupportController {
  constructor(
    private readonly support: SupportService,
    private readonly auth: AuthService,
  ) {}

  /** Body optional: {reason} (in the gym's activity log). → MeResponse, the session now in this gym. */
  @Post('tenants/:id/enter')
  @HttpCode(200)
  async enter(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(enterSupportSchema)) body: z.infer<typeof enterSupportSchema>) {
    await this.support.enter(id, body.reason);
    return this.auth.me();
  }

  /** Back to the admin console → MeResponse (tenant null). Outside a support visit nothing changes. */
  @Post('support/exit')
  @HttpCode(200)
  async exit() {
    await this.support.exit();
    return this.auth.me();
  }
}
