import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { adminListingListQuerySchema, adminListingReportListQuerySchema, listingDecisionSchema, resolveListingReportSchema } from '../shared';
import { PlatformAdminOnly } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { GymDetailService, SIGNED_MEDIA } from '../public/gym-detail.service';
import { ListingsService } from './listings.service';

/** Platform admins: review gyms before they appear in the public directory; take-downs; visitors' reports. */
@Controller('admin')
@PlatformAdminOnly()
export class AdminListingsController {
  constructor(
    private readonly listings: ListingsService,
    private readonly detail: GymDetailService,
  ) {}

  /** ?status=PENDING (default, oldest first)|APPROVED|REJECTED|HIDDEN &q (name / address) &page &pageSize */
  @Get('listings')
  list(@Query(new ZodPipe(adminListingListQuerySchema)) q: z.infer<typeof adminListingListQuerySchema>) {
    return this.listings.list(q);
  }

  /** Tab counts; the nav badge is pending + openReports. */
  @Get('listings/summary')
  summary() {
    return this.listings.summary();
  }

  @Get('listings/:tenantId')
  row(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.listings.row(tenantId);
  }

  /** The gym page exactly as visitors would see it (PublicGymDetail), with signed image links (about an hour). */
  @Get('listings/:tenantId/preview')
  async preview(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    const gym = await this.detail.detail({ id: tenantId, deletedAt: null }, SIGNED_MEDIA);
    if (!gym) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Gym not found' });
    return gym;
  }

  @Post('listings/:tenantId/approve')
  @HttpCode(200)
  approve(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.listings.approve(tenantId);
  }

  @Post('listings/:tenantId/reject')
  @HttpCode(200)
  reject(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body(new ZodPipe(listingDecisionSchema)) body: z.infer<typeof listingDecisionSchema>) {
    return this.listings.reject(tenantId, body.reason);
  }

  @Post('listings/:tenantId/hide')
  @HttpCode(200)
  hide(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body(new ZodPipe(listingDecisionSchema)) body: z.infer<typeof listingDecisionSchema>) {
    return this.listings.hide(tenantId, body.reason);
  }

  @Post('listings/:tenantId/unhide')
  @HttpCode(200)
  unhide(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.listings.unhide(tenantId);
  }

  /** ?status=OPEN (default)|RESOLVED &tenantId &page &pageSize */
  @Get('listing-reports')
  reports(@Query(new ZodPipe(adminListingReportListQuerySchema)) q: z.infer<typeof adminListingReportListQuerySchema>) {
    return this.listings.reports(q);
  }

  @Post('listing-reports/:id/resolve')
  @HttpCode(200)
  resolve(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(resolveListingReportSchema)) body: z.infer<typeof resolveListingReportSchema>) {
    return this.listings.resolveReport(id, body);
  }
}
