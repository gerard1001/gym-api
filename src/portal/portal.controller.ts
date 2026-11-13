import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import {
  claimListQuerySchema,
  confirmClaimSchema,
  memberCalendarQuerySchema,
  memberEventSignupSchema,
  portalClaimSchema,
  portalPreviewSchema,
  rejectClaimSchema,
  sendMemberMessageSchema,
  sendMemberPageLinkSchema,
} from '../shared';
import { Public, RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { runAsTenant } from '../common/request-context';
import { MessagingService } from '../messaging/messaging.service';
import { MemberLinksService } from './member-links.service';
import { PortalService } from './portal.service';
import { PaymentClaimsService } from './payment-claims.service';
import { BillingArea, RequireFeature } from '../saas/saas.guard';
import { MemberCalendarService } from '../members/member-calendar.service';
import { PageService } from '../page/page.service';
import { GymEventsService } from '../gym-events/gym-events.service';
import { signedMediaUrl } from '../files/signed-media';

/**
 * The member's own page (opened from a personal link — no account). The link token is sent in
 * the `X-Member-Link` header (the page reads it from its URL /m/<token>). Public, rate-limited.
 */
@Controller('portal')
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000 } })
export class PortalController {
  constructor(
    private readonly links: MemberLinksService,
    private readonly portal: PortalService,
    private readonly calendar: MemberCalendarService,
    private readonly page: PageService,
    private readonly gymEvents: GymEventsService,
  ) {}

  /** Runs `fn` as the link's member, in their gym. */
  private async as<T>(token: string | undefined, fn: (memberId: string, expiresAt: Date) => Promise<T>) {
    const link = await this.links.resolve(token ?? '');
    const { status: _status, ...tenant } = link.tenant;
    return runAsTenant(tenant, () => fn(link.memberId, link.expiresAt));
  }

  @Get('me')
  me(@Headers('x-member-link') token?: string) {
    return this.as(token, (memberId, expiresAt) => this.portal.me(memberId, expiresAt));
  }

  /** The member's own calendar (covered / frozen days, visits, classes, payments). */
  @Get('calendar')
  memberCalendar(@Headers('x-member-link') token: string | undefined, @Query(new ZodPipe(memberCalendarQuerySchema)) q: z.infer<typeof memberCalendarQuerySchema>) {
    return this.as(token, (memberId) => this.calendar.get(memberId, q));
  }

  /** Upcoming events (public and members-only) with the member's own sign-up. */
  @Get('events')
  events(@Headers('x-member-link') token: string | undefined) {
    return this.as(token, (memberId) => this.gymEvents.memberEvents(memberId, signedMediaUrl));
  }

  @Post('events/:id/signup')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  eventSignup(@Headers('x-member-link') token: string | undefined, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(memberEventSignupSchema)) body: z.infer<typeof memberEventSignupSchema>) {
    return this.as(token, (memberId) => this.gymEvents.memberSignUp(memberId, id, body));
  }

  @Post('events/:id/cancel')
  @HttpCode(200)
  eventCancel(@Headers('x-member-link') token: string | undefined, @Param('id', ParseUUIDPipe) id: string) {
    return this.as(token, (memberId) => this.gymEvents.memberCancel(memberId, id));
  }

  /** The gym's posts for its members (public and members-only). */
  @Get('posts')
  posts(@Headers('x-member-link') token: string | undefined) {
    return this.as(token, () => this.page.memberPosts());
  }

  @Get('plans')
  plans(@Headers('x-member-link') token?: string) {
    return this.as(token, () => this.portal.plans());
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Headers('x-member-link') token: string | undefined, @Body(new ZodPipe(portalPreviewSchema)) body: z.infer<typeof portalPreviewSchema>) {
    return this.as(token, (memberId) => this.portal.preview(memberId, body));
  }

  /** "I paid" — for the gym to check and confirm. */
  @Post('claims')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  claim(@Headers('x-member-link') token: string | undefined, @Body(new ZodPipe(portalClaimSchema)) body: z.infer<typeof portalClaimSchema>) {
    return this.as(token, (memberId) => this.portal.claim(memberId, body));
  }

  @Post('claims/:id/cancel')
  @HttpCode(200)
  cancel(@Headers('x-member-link') token: string | undefined, @Param('id', ParseUUIDPipe) id: string) {
    return this.as(token, (memberId) => this.portal.cancelClaim(memberId, id));
  }
}

/** Staff share or stop a member's page link. */
@RequireFeature('member_page')
@Controller('members/:id')
@BillingArea('messaging')
export class MemberPageLinkController {
  constructor(
    private readonly links: MemberLinksService,
    private readonly messaging: MessagingService,
  ) {}

  /** A new link to copy (e.g. into a WhatsApp chat). Valid 30 days. */
  @Post('page-link')
  @RequirePermissions('messages.send')
  create(@Param('id', ParseUUIDPipe) id: string) {
    return this.links.create(id);
  }

  /** Send a new link with the gym's "Link to their page" message. */
  @Post('page-link/send')
  @RequirePermissions('messages.send')
  send(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(sendMemberPageLinkSchema)) body: z.infer<typeof sendMemberPageLinkSchema>) {
    return this.messaging.sendToMember(id, sendMemberMessageSchema.parse({ channel: body.channel, templateKey: 'MEMBER_PAGE' }));
  }

  /** Stop every link of this member. */
  @Delete('page-links')
  @HttpCode(200)
  @RequirePermissions('members.edit')
  revoke(@Param('id', ParseUUIDPipe) id: string) {
    return this.links.revokeAll(id);
  }
}

/** "Payments to confirm": what members say they paid from their page. */
@Controller('payment-claims')
@BillingArea('payments')
export class PaymentClaimsController {
  constructor(private readonly claims: PaymentClaimsService) {}

  @Get()
  @RequirePermissions('payments.view')
  list(@Query(new ZodPipe(claimListQuerySchema)) q: z.infer<typeof claimListQuerySchema>) {
    return this.claims.list(q);
  }

  @Get(':id')
  @RequirePermissions('payments.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.claims.get(id);
  }

  /** Renewals also need subscriptions.manage. */
  @Post(':id/confirm')
  @HttpCode(200)
  @RequirePermissions('payments.record')
  confirm(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(confirmClaimSchema)) body: z.infer<typeof confirmClaimSchema>) {
    return this.claims.confirm(id, body);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions('payments.record')
  reject(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(rejectClaimSchema)) body: z.infer<typeof rejectClaimSchema>) {
    return this.claims.reject(id, body);
  }
}
