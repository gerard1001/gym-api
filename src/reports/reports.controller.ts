import { Controller, Get, Query } from '@nestjs/common';
import type { z } from 'zod';
import { attendanceReportQuerySchema, inactiveMembersQuerySchema, profitReportQuerySchema, retentionReportQuerySchema, revenueReportQuerySchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { ReportsService } from './reports.service';
import { RequireFeature } from '../saas/saas.guard';

/** Reports. Revenue, retention and attendance need reports.view; the inactive list needs members.view. */
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** Money in and out over a period, grouped by day, month, branch, method or staff. */
  @Get('revenue')
  @RequirePermissions('reports.view')
  revenue(@Query(new ZodPipe(revenueReportQuerySchema)) q: z.infer<typeof revenueReportQuerySchema>) {
    return this.reports.revenue(q);
  }

  /** Revenue − paid expenses, by month, branch or expense category. */
  @Get('profit')
  @RequireFeature('advanced_reports')
  @RequirePermissions('reports.view')
  profit(@Query(new ZodPipe(profitReportQuerySchema)) q: z.infer<typeof profitReportQuerySchema>) {
    return this.reports.profit(q);
  }

  /** Visits per day, hour and weekday (busiest hours). */
  @Get('attendance')
  @RequireFeature('advanced_reports')
  @RequirePermissions('reports.view')
  attendance(@Query(new ZodPipe(attendanceReportQuerySchema)) q: z.infer<typeof attendanceReportQuerySchema>) {
    return this.reports.attendance(q);
  }

  /** Active members who have not visited for N days. Desk staff use it to call members, so members.view. */
  @Get('inactive-members')
  @RequirePermissions('members.view')
  inactive(@Query(new ZodPipe(inactiveMembersQuerySchema)) q: z.infer<typeof inactiveMembersQuerySchema>) {
    return this.reports.inactiveMembers(q);
  }

  /** Memberships that ended in a period and whether the member renewed. */
  @Get('retention')
  @RequireFeature('advanced_reports')
  @RequirePermissions('reports.view')
  retention(@Query(new ZodPipe(retentionReportQuerySchema)) q: z.infer<typeof retentionReportQuerySchema>) {
    return this.reports.retention(q);
  }
}
