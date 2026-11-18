import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import {
  claimListQuerySchema,
  confirmClaimSchema,
  memberCalendarQuerySchema,
  memberEventSignupSchema,
  portalClaimSchema,
  portalCreditRenewSchema,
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
import { MemberAuthService } from '../member-auth/member-auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { SaasService } from '../saas/saas.service';
import { AppError } from '../common/errors';
import type { Request } from 'express';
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
    private readonly memberAuth: MemberAuthService,
    private readonly prisma: PrismaService,
    private readonly saas: SaasService,
  ) {}

  /**
   * Runs `fn` as the member, in their gym: from a personal link (X-Member-Link), or a signed-in
   * member (app Bearer gpm_… / web cookie; X-Member-Id picks the gym when they have several).
   */
  private async as<T>(req: Request, fn: (memberId: string, expiresAt: Date) => Promise<T>) {
    const linkToken = req.headers['x-member-link'];
    if (typeof linkToken === 'string' && linkToken) {
      const link = await this.links.resolve(linkToken);
      const { status: _status, ...tenant } = link.tenant;
      return runAsTenant(tenant, () => fn(link.memberId, link.expiresAt));
    }
    const session = await this.memberAuth.require(req);
    const m = await this.memberAuth.memberFor(req, session);
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({
      where: { id: m.gym.id },
      select: { id: true, name: true, currency: true, timezone: true, renewalMode: true, expiringSoonDays: true },
    });
    if (!(await this.saas.hasFeature(tenant.id, 'member_page')))
      throw new AppError('FEATURE_NOT_IN_PLAN', 'This gym does not offer the member page', HttpStatus.FORBIDDEN);
    return runAsTenant(tenant, () => fn(m.memberId, session.expiresAt));
  }

  @Get('me')
  me(@Req() req: Request) {
    return this.as(req, (memberId, expiresAt) => this.portal.me(memberId, expiresAt));
  }

  /** What the gym sent the member (app notifications, WhatsApp, SMS), newest first, 90 days. */
  @Get('messages')
  messages(@Req() req: Request) {
    return this.as(req, (memberId) => this.portal.messages(memberId));
  }

  /** The member's own calendar (covered / frozen days, visits, classes, payments). */
  @Get('calendar')
  memberCalendar(@Req() req: Request, @Query(new ZodPipe(memberCalendarQuerySchema)) q: z.infer<typeof memberCalendarQuerySchema>) {
    return this.as(req, (memberId) => this.calendar.get(memberId, q));
  }

  /** Upcoming events (public and members-only) with the member's own sign-up. */
  @Get('events')
  events(@Req() req: Request) {
    return this.as(req, (memberId) => this.gymEvents.memberEvents(memberId, signedMediaUrl));
  }

  @Post('events/:id/signup')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  eventSignup(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(memberEventSignupSchema)) body: z.infer<typeof memberEventSignupSchema>,
  ) {
    return this.as(req, (memberId) => this.gymEvents.memberSignUp(memberId, id, body));
  }

  @Post('events/:id/cancel')
  @HttpCode(200)
  eventCancel(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.as(req, (memberId) => this.gymEvents.memberCancel(memberId, id));
  }

  /** The gym's posts for its members (public and members-only). */
  @Get('posts')
  posts(@Req() req: Request) {
    return this.as(req, () => this.page.memberPosts());
  }

  /** One post (public or members-only) in full. */
  @Get('posts/:id')
  post(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.as(req, () => this.page.memberPost(id));
  }

  @Get('plans')
  plans(@Req() req: Request) {
    return this.as(req, () => this.portal.plans());
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Req() req: Request, @Body(new ZodPipe(portalPreviewSchema)) body: z.infer<typeof portalPreviewSchema>) {
    return this.as(req, (memberId) => this.portal.preview(memberId, body));
  }

  /** Credit covers the whole price: the membership is made at once (see portalCreditRenewSchema). */
  @Post('renew-with-credit')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  renewWithCredit(@Req() req: Request, @Body(new ZodPipe(portalCreditRenewSchema)) body: z.infer<typeof portalCreditRenewSchema>) {
    return this.as(req, (memberId) => this.portal.renewWithCredit(memberId, body));
  }

  /** "I paid" — for the gym to check and confirm. */
  @Post('claims')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  claim(@Req() req: Request, @Body(new ZodPipe(portalClaimSchema)) body: z.infer<typeof portalClaimSchema>) {
    return this.as(req, (memberId) => this.portal.claim(memberId, body));
  }

  @Post('claims/:id/cancel')
  @HttpCode(200)
  cancel(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.as(req, (memberId) => this.portal.cancelClaim(memberId, id));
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
