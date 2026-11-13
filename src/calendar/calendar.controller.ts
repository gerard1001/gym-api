import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import type { z } from 'zod';
import { attendanceNowQuerySchema, memberCalendarQuerySchema, renewalsCalendarQuerySchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { BillingArea } from '../saas/saas.guard';
import { MemberCalendarService } from '../members/member-calendar.service';
import { CalendarService } from './calendar.service';

/** Calendars and live displays (read-only). */
@BillingArea('members')
@Controller()
export class CalendarController {
  constructor(
    private readonly calendar: CalendarService,
    private readonly memberCalendar: MemberCalendarService,
  ) {}

  /** A member's days: covered / frozen / not covered, visits, classes, payments. */
  @Get('members/:id/calendar')
  @RequirePermissions('members.view')
  member(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(memberCalendarQuerySchema)) q: z.infer<typeof memberCalendarQuerySchema>) {
    return this.memberCalendar.get(id, q);
  }

  /** Memberships ending per day, renewed or not. */
  @Get('calendar/renewals')
  @RequirePermissions('members.view')
  renewals(@Query(new ZodPipe(renewalsCalendarQuerySchema)) q: z.infer<typeof renewalsCalendarQuerySchema>) {
    return this.calendar.renewals(q);
  }

  /** Who is in the gym now. */
  @Get('attendance/now')
  @RequirePermissions('members.view')
  now(@Query(new ZodPipe(attendanceNowQuerySchema)) q: z.infer<typeof attendanceNowQuerySchema>) {
    return this.calendar.now(q);
  }
}
