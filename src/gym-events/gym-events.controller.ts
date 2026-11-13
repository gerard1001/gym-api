import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { z } from 'zod';
import { cancelEventSchema, eventListQuerySchema, gymEventSchema, staffEventSignupSchema, updateGymEventSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { uploadOptions } from '../files/storage.service';
import { BillingArea } from '../saas/saas.guard';
import { GymEventsService } from './gym-events.service';

/** Events on the gym page: create, publish, sign-ups, attendance. */
@BillingArea('settings')
@Controller('page/events')
@RequirePermissions('page.manage')
export class GymEventsController {
  constructor(private readonly events: GymEventsService) {}

  @Get()
  list(@Query(new ZodPipe(eventListQuerySchema)) q: z.infer<typeof eventListQuerySchema>) {
    return this.events.list(q.when);
  }

  @Post()
  create(@Body(new ZodPipe(gymEventSchema)) body: z.infer<typeof gymEventSchema>) {
    return this.events.create(body);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.events.get(id);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateGymEventSchema)) body: z.infer<typeof updateGymEventSchema>) {
    return this.events.update(id, body);
  }

  /** Cancels the event and every sign-up (people with an email are told). */
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(cancelEventSchema)) body: z.infer<typeof cancelEventSchema>) {
    return this.events.cancel(id, body.reason);
  }

  /** Drafts only. */
  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.events.remove(id);
  }

  @Post(':id/cover')
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  cover(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File) {
    return this.events.cover(id, file);
  }

  /** Staff add someone (a member, or name + phone); force ignores capacity and deadline. */
  @Post(':id/signups')
  addSignup(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(staffEventSignupSchema)) body: z.infer<typeof staffEventSignupSchema>) {
    return this.events.staffSignup(id, body);
  }

  @Post(':id/signups/:signupId/attended')
  @HttpCode(200)
  attended(@Param('id', ParseUUIDPipe) id: string, @Param('signupId', ParseUUIDPipe) signupId: string) {
    return this.events.setAttendance(id, signupId, 'ATTENDED');
  }

  @Post(':id/signups/:signupId/no-show')
  @HttpCode(200)
  noShow(@Param('id', ParseUUIDPipe) id: string, @Param('signupId', ParseUUIDPipe) signupId: string) {
    return this.events.setAttendance(id, signupId, 'NO_SHOW');
  }

  /** Undo attended / no-show. */
  @Post(':id/signups/:signupId/reset')
  @HttpCode(200)
  reset(@Param('id', ParseUUIDPipe) id: string, @Param('signupId', ParseUUIDPipe) signupId: string) {
    return this.events.setAttendance(id, signupId, 'CONFIRMED');
  }

  @Post(':id/signups/:signupId/cancel')
  @HttpCode(200)
  cancelSignup(@Param('id', ParseUUIDPipe) id: string, @Param('signupId', ParseUUIDPipe) signupId: string) {
    return this.events.staffCancelSignup(id, signupId);
  }
}
