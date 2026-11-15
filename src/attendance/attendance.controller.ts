import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { addPastVisitSchema, attendanceListQuerySchema, checkInSchema, doorStatusQuerySchema, offlineSyncSchema, reasonSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { AttendanceService } from './attendance.service';
import { MemberQrService } from './member-qr.service';
import { BillingArea } from '../saas/saas.guard';

@Controller()
@BillingArea('checkin')
export class AttendanceController {
  constructor(
    private readonly attendance: AttendanceService,
    private readonly qr: MemberQrService,
  ) {}

  /** For the staff app to run the door offline: members with today's door status, printed-card hashes. */
  @Get('attendance/door-list')
  @RequirePermissions('attendance.checkin')
  doorList() {
    return this.attendance.doorList();
  }

  /** Scans queued while the door was offline; recorded at the time they were scanned. */
  @Post('attendance/offline-sync')
  @HttpCode(200)
  @RequirePermissions('attendance.checkin')
  offlineSync(@Body(new ZodPipe(offlineSyncSchema)) body: z.infer<typeof offlineSyncSchema>) {
    return this.attendance.syncOffline(body);
  }

  /** What the door would say for a member or a scanned code, without checking in. */
  @Get('attendance/status')
  @RequirePermissions('attendance.checkin')
  status(@Query(new ZodPipe(doorStatusQuerySchema)) q: z.infer<typeof doorStatusQuerySchema>) {
    return this.attendance.status(q);
  }

  /** Check a member in (search or QR). Always 200: outcome CHECKED_IN, ALREADY_IN or REFUSED. */
  @Post('attendance/check-in')
  @HttpCode(200)
  @RequirePermissions('attendance.checkin')
  checkIn(@Body(new ZodPipe(checkInSchema)) body: z.infer<typeof checkInSchema>) {
    return this.attendance.checkIn(body);
  }

  @Get('attendance')
  @RequirePermissions('members.view')
  list(@Query(new ZodPipe(attendanceListQuerySchema)) q: z.infer<typeof attendanceListQuerySchema>) {
    return this.attendance.list(q);
  }

  /** A visit that happened but was not recorded (paper list, forgot to scan). */
  @Post('attendance/manual')
  @RequirePermissions('attendance.override')
  addPastVisit(@Body(new ZodPipe(addPastVisitSchema)) body: z.infer<typeof addPastVisitSchema>) {
    return this.attendance.addPastVisit(body);
  }

  /** Undo a mistaken check-in (a visit-pack visit is given back). */
  @Post('attendance/:id/void')
  @HttpCode(200)
  @RequirePermissions('attendance.checkin')
  void(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.attendance.void(id, body.reason);
  }

  @Post('attendance/:id/check-out')
  @HttpCode(200)
  @RequirePermissions('attendance.checkin')
  checkOut(@Param('id', ParseUUIDPipe) id: string) {
    return this.attendance.checkOut(id);
  }

  // ---------- Member QR code ----------

  @Get('members/:id/qr-code')
  @RequirePermissions('members.view')
  qrStatus(@Param('id', ParseUUIDPipe) id: string) {
    return this.qr.get(id);
  }

  /** Make a new code (replaces the old one). The code is in the response only this once. */
  @Post('members/:id/qr-code')
  @RequirePermissions('members.edit')
  issueQr(@Param('id', ParseUUIDPipe) id: string) {
    return this.qr.issue(id);
  }

  /** New code sent as an image on WhatsApp (replaces the old one). */
  @Post('members/:id/qr-code/send')
  @RequirePermissions('members.edit', 'messages.send')
  sendQr(@Param('id', ParseUUIDPipe) id: string) {
    return this.qr.sendByWhatsApp(id);
  }

  @Delete('members/:id/qr-code')
  @HttpCode(200)
  @RequirePermissions('members.edit')
  revokeQr(@Param('id', ParseUUIDPipe) id: string) {
    return this.qr.revoke(id);
  }
}
