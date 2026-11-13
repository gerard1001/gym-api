import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  attendBookingSchema,
  classBookingSchema,
  classSessionsQuerySchema,
  createClassSessionsSchema,
  gymClassSchema,
  reasonSchema,
  updateClassSessionSchema,
  updateGymClassSchema,
} from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { ClassesService } from './classes.service';
import { BillingArea, RequireFeature } from '../saas/saas.guard';

/**
 * Classes and the timetable. Reading needs members.view; planning classes and sessions needs
 * classes.manage; booking members and marking who came needs classes.book.
 */
@RequireFeature('classes')
@Controller()
@BillingArea('classes')
export class ClassesController {
  constructor(private readonly classes: ClassesService) {}

  @Get('classes')
  @RequirePermissions('members.view')
  listClasses(@Query('includeArchived') includeArchived?: string) {
    return this.classes.listClasses(includeArchived === 'true');
  }

  @Post('classes')
  @RequirePermissions('classes.manage')
  createClass(@Body(new ZodPipe(gymClassSchema)) body: z.infer<typeof gymClassSchema>) {
    return this.classes.createClass(body);
  }

  @Get('classes/:id')
  @RequirePermissions('members.view')
  getClass(@Param('id', ParseUUIDPipe) id: string) {
    return this.classes.getClass(id);
  }

  @Patch('classes/:id')
  @RequirePermissions('classes.manage')
  updateClass(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateGymClassSchema)) body: z.infer<typeof updateGymClassSchema>) {
    return this.classes.updateClass(id, body);
  }

  /** One session, or weekly ones with `repeat`. */
  @Post('classes/:id/sessions')
  @RequirePermissions('classes.manage')
  createSessions(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(createClassSessionsSchema)) body: z.infer<typeof createClassSessionsSchema>) {
    return this.classes.createSessions(id, body);
  }

  /** The timetable (default: the next 7 days). `trainerId=me` for a trainer's own sessions. */
  @Get('class-sessions')
  @RequirePermissions('members.view')
  listSessions(@Query(new ZodPipe(classSessionsQuerySchema)) q: z.infer<typeof classSessionsQuerySchema>) {
    return this.classes.listSessions(q);
  }

  @Get('class-sessions/:id')
  @RequirePermissions('members.view')
  getSession(@Param('id', ParseUUIDPipe) id: string) {
    return this.classes.getSession(id);
  }

  @Patch('class-sessions/:id')
  @RequirePermissions('classes.manage')
  updateSession(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateClassSessionSchema)) body: z.infer<typeof updateClassSessionSchema>) {
    return this.classes.updateSession(id, body);
  }

  @Post('class-sessions/:id/cancel')
  @HttpCode(200)
  @RequirePermissions('classes.manage')
  cancelSession(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.classes.cancelSession(id, body.reason);
  }

  @Post('class-sessions/:id/bookings')
  @RequirePermissions('classes.book')
  book(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(classBookingSchema)) body: z.infer<typeof classBookingSchema>) {
    return this.classes.book(id, body.memberId);
  }

  @Delete('class-sessions/:id/bookings/:bookingId')
  @HttpCode(200)
  @RequirePermissions('classes.book')
  cancelBooking(@Param('id', ParseUUIDPipe) id: string, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    return this.classes.cancelBooking(id, bookingId);
  }

  /** Mark attended; checks them in at the door unless they already came in that day. */
  @Post('class-sessions/:id/bookings/:bookingId/attend')
  @HttpCode(200)
  @RequirePermissions('classes.book')
  attend(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body(new ZodPipe(attendBookingSchema)) body: z.infer<typeof attendBookingSchema>,
  ) {
    return this.classes.attend(id, bookingId, body);
  }

  @Post('class-sessions/:id/bookings/:bookingId/no-show')
  @HttpCode(200)
  @RequirePermissions('classes.book')
  noShow(@Param('id', ParseUUIDPipe) id: string, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    return this.classes.noShow(id, bookingId);
  }

  /** A member's upcoming bookings (`?past=true` for earlier ones). */
  @Get('members/:id/class-bookings')
  @RequirePermissions('members.view')
  memberBookings(@Param('id', ParseUUIDPipe) id: string, @Query('past') past?: string) {
    return this.classes.memberBookings(id, past === 'true');
  }
}
