import { HttpStatus, Injectable } from '@nestjs/common';
import type { ClassBooking, ClassSession, GymClass, Prisma } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  dateInTimezone,
  diffDays,
  type CalendarDate,
  type classSessionsQuerySchema,
  type attendBookingSchema,
  type createClassSessionsSchema,
  type gymClassSchema,
  type updateClassSessionSchema,
  type updateGymClassSchema,
} from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday } from '../common/request-context';
import { toDbDate } from '../common/db-dates';
import { toZonedIso, zonedDateTime, zonedDayStart } from '../common/tz';
import { BranchesService } from '../branches/branches.service';
import { AttendanceService } from '../attendance/attendance.service';

const MAX_SESSIONS = 100;
/** Bookings that hold a place (or a waitlist spot). */
const LIVE = ['BOOKED', 'WAITLISTED', 'ATTENDED', 'NO_SHOW'] as const;

type SessionWithParts = ClassSession & { class: GymClass; bookings: Pick<ClassBooking, 'status'>[] };

/**
 * Classes (kinds of class), sessions on the timetable, and members' bookings. A full session puts
 * new bookings on a waitlist; a cancelled booking hands its place to the first on the waitlist.
 * Marking a member attended checks them in at the door (same rules), unless they already came in
 * today.
 */
@Injectable()
export class ClassesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly branches: BranchesService,
    private readonly attendance: AttendanceService,
  ) {}

  // ---------- Classes ----------

  private presentClass(c: GymClass) {
    return {
      id: c.id,
      name: c.name,
      description: c.description,
      branchId: c.branchId,
      defaultCapacity: c.defaultCapacity,
      defaultDurationMinutes: c.defaultDurationMinutes,
      color: c.color,
      status: c.status,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  async listClasses(includeArchived: boolean) {
    const rows = await this.prisma.db.gymClass.findMany({ where: includeArchived ? {} : { status: 'ACTIVE' }, orderBy: { name: 'asc' } });
    const today = zonedDayStart(gymToday(), currentTenant().timezone);
    const upcoming = await this.prisma.db.classSession.groupBy({
      by: ['classId'],
      where: { status: 'SCHEDULED', startsAt: { gte: today } },
      _count: { _all: true },
    });
    const counts = new Map(upcoming.map((u) => [u.classId, u._count._all]));
    return rows.map((c) => ({ ...this.presentClass(c), upcomingSessions: counts.get(c.id) ?? 0 }));
  }

  private async loadClass(id: string) {
    const c = await this.prisma.db.gymClass.findUnique({ where: { id } });
    if (!c) throw notFound('Class');
    return c;
  }

  async getClass(id: string) {
    return this.presentClass(await this.loadClass(id));
  }

  private async assertUniqueName(name: string, exceptId?: string) {
    const clash = await this.prisma.db.gymClass.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) } });
    if (clash) throw new AppError('DUPLICATE_CLASS', `A class named "${clash.name}" already exists`, HttpStatus.CONFLICT, { fieldErrors: { name: 'Name already used' } });
  }

  async createClass(input: z.infer<typeof gymClassSchema>) {
    await this.assertUniqueName(input.name);
    if (input.branchId) await this.branches.assertBranch(input.branchId);
    const c = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.gymClass.create({ data: { tenantId: currentTenant().id, ...input } });
      await this.audit.log({ action: 'class.created', entityType: 'GymClass', entityId: row.id, summary: `Created class "${row.name}"`, after: input }, tx);
      return row;
    });
    return this.presentClass(c);
  }

  async updateClass(id: string, input: z.infer<typeof updateGymClassSchema>) {
    const c = await this.loadClass(id);
    if (input.name && input.name !== c.name) await this.assertUniqueName(input.name, id);
    if (input.branchId) await this.branches.assertBranch(input.branchId);
    const { before, after, changed } = diff(c, input as Partial<GymClass>);
    if (!changed.length) return this.presentClass(c);
    const archiving = input.status === 'ARCHIVED' && c.status !== 'ARCHIVED';
    const row = await this.prisma.db.$transaction(async (tx) => {
      const u = await tx.gymClass.update({ where: { id }, data: input });
      // An archived class has no more sessions: cancel the upcoming ones and their bookings.
      let cancelled = 0;
      if (archiving) {
        const upcoming = await tx.classSession.findMany({ where: { classId: id, status: 'SCHEDULED', startsAt: { gte: new Date() } }, select: { id: true } });
        cancelled = upcoming.length;
        if (cancelled) {
          const ids = upcoming.map((s) => s.id);
          await tx.classSession.updateMany({ where: { id: { in: ids } }, data: { status: 'CANCELLED', cancelReason: 'Class archived' } });
          await tx.classBooking.updateMany({ where: { sessionId: { in: ids }, status: { in: ['BOOKED', 'WAITLISTED'] } }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
        }
      }
      await this.audit.log(
        { action: 'class.updated', entityType: 'GymClass', entityId: id, summary: `Updated class "${u.name}" (${changed.join(', ')})${cancelled ? `; ${cancelled} upcoming session${cancelled === 1 ? '' : 's'} cancelled` : ''}`, before, after },
        tx,
      );
      return u;
    });
    return this.presentClass(row);
  }

  // ---------- Sessions ----------

  private async assertTrainer(trainerId: string | null | undefined) {
    if (!trainerId) return;
    const staff = await this.prisma.db.staffMembership.findUnique({ where: { id: trainerId } });
    if (!staff || staff.status !== 'ACTIVE') {
      throw new AppError('TRAINER_NOT_FOUND', 'Choose an active staff member to lead the class', HttpStatus.BAD_REQUEST, { fieldErrors: { trainerId: 'Unknown staff member' } });
    }
  }

  private async staffNames(ids: (string | null)[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    if (!unique.length) return new Map<string, string>();
    const rows = await this.prisma.db.staffMembership.findMany({ where: { id: { in: unique } }, include: { user: { select: { fullName: true } } } });
    return new Map(rows.map((r) => [r.id, r.user.fullName]));
  }

  private presentSession(s: SessionWithParts, trainers: Map<string, string>) {
    const tz = currentTenant().timezone;
    const booked = s.bookings.filter((b) => b.status === 'BOOKED' || b.status === 'ATTENDED' || b.status === 'NO_SHOW').length;
    const waitlisted = s.bookings.filter((b) => b.status === 'WAITLISTED').length;
    return {
      id: s.id,
      class: { id: s.class.id, name: s.class.name, color: s.class.color },
      branchId: s.branchId,
      /** Gym time with offset, e.g. "2026-11-20T18:00:00+02:00". */
      startsAt: toZonedIso(s.startsAt, tz),
      endsAt: toZonedIso(s.endsAt, tz),
      date: dateInTimezone(s.startsAt, tz),
      durationMinutes: Math.round((s.endsAt.getTime() - s.startsAt.getTime()) / 60_000),
      capacity: s.capacity,
      booked,
      waitlisted,
      attended: s.bookings.filter((b) => b.status === 'ATTENDED').length,
      /** null = no limit. */
      spotsLeft: s.capacity == null ? null : Math.max(0, s.capacity - booked),
      trainer: s.trainerId ? { id: s.trainerId, name: trainers.get(s.trainerId) ?? null } : null,
      status: s.status,
      cancelReason: s.cancelReason,
      notes: s.notes,
    };
  }

  private async loadSession(id: string) {
    const s = await this.prisma.db.classSession.findUnique({ where: { id }, include: { class: true, bookings: { select: { status: true } } } });
    if (!s) throw notFound('Class session');
    return s;
  }

  /** Weekly (or single) sessions of a class, at the same gym time each day. */
  async createSessions(classId: string, input: z.infer<typeof createClassSessionsSchema>) {
    const c = await this.loadClass(classId);
    if (c.status !== 'ACTIVE') throw new AppError('CLASS_ARCHIVED', `"${c.name}" is archived — restore it first`, HttpStatus.CONFLICT);
    await this.assertTrainer(input.trainerId);
    const branchId = input.branchId !== undefined ? input.branchId : c.branchId;
    if (branchId) await this.branches.assertBranch(branchId);
    const tz = currentTenant().timezone;
    const minutes = input.durationMinutes ?? c.defaultDurationMinutes;
    const dates: CalendarDate[] = [];
    if (input.dates) dates.push(...input.dates);
    else if (input.repeat) {
      for (let d = input.date!; d <= input.repeat.until; d = addDays(d, 1)) {
        const dow = ((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7) + 1; // 1 = Monday
        if (input.repeat.weekdays.includes(dow)) dates.push(d);
        if (dates.length > MAX_SESSIONS) break;
      }
    } else dates.push(input.date!);
    if (!dates.length) throw new AppError('NO_SESSIONS', 'No dates match those weekdays', HttpStatus.BAD_REQUEST, { fieldErrors: { repeat: 'No matching dates' } });
    const times = input.startTimes ?? [input.startTime!];
    if (dates.length * times.length > MAX_SESSIONS) {
      throw new AppError('TOO_MANY_SESSIONS', `At most ${MAX_SESSIONS} sessions at once`, HttpStatus.BAD_REQUEST, { fieldErrors: { repeat: 'Too many sessions' } });
    }
    // Skip any that already exist (same class, day and time), so adding more days twice is harmless.
    const wanted = dates.flatMap((d) => times.map((time) => zonedDateTime(d, time, tz)));
    const existing = await this.prisma.db.classSession.findMany({ where: { classId, status: 'SCHEDULED', startsAt: { in: wanted } }, select: { startsAt: true } });
    const taken = new Set(existing.map((e) => e.startsAt.getTime()));
    const starts = wanted.filter((w) => !taken.has(w.getTime()));
    if (!starts.length) throw new AppError('SESSIONS_EXIST', 'These sessions are already on the timetable', HttpStatus.CONFLICT);
    const rows = starts.map((startsAt) => {
      return {
        tenantId: currentTenant().id,
        classId,
        branchId,
        startsAt,
        endsAt: new Date(startsAt.getTime() + minutes * 60_000),
        capacity: input.capacity !== undefined ? input.capacity : c.defaultCapacity,
        trainerId: input.trainerId ?? null,
        notes: input.notes,
        createdById: ctx().userId ?? null,
      };
    });
    const created = await this.prisma.db.$transaction(async (tx) => {
      await tx.classSession.createMany({ data: rows });
      await this.audit.log(
        {
          action: 'class.sessions_created',
          entityType: 'GymClass',
          entityId: classId,
          summary: `Scheduled ${rows.length} session${rows.length === 1 ? '' : 's'} of "${c.name}" at ${times.join(', ')} (${dates[0]}${dates.length > 1 ? ` → ${dates.at(-1)}, ${dates.length} days` : ''})`,
        },
        tx,
      );
      return tx.classSession.findMany({
        where: { classId, startsAt: { in: rows.map((r) => r.startsAt) } },
        include: { class: true, bookings: { select: { status: true } } },
        orderBy: { startsAt: 'asc' },
      });
    });
    const trainers = await this.staffNames(created.map((s) => s.trainerId));
    return { created: created.length, skipped: wanted.length - starts.length, sessions: created.map((s) => this.presentSession(s, trainers)) };
  }

  /** The timetable: sessions in a period (default the next 7 days), soonest first. */
  async listSessions(q: z.infer<typeof classSessionsQuerySchema>) {
    const tz = currentTenant().timezone;
    const today = gymToday();
    const from = q.from ?? today;
    const to = q.to ?? addDays(from, 6);
    if (to < from) throw new AppError('VALIDATION_FAILED', '"to" must be on or after "from"', 400, { fieldErrors: { to: 'Before from' } });
    if (diffDays(from, to) > 92) throw new AppError('VALIDATION_FAILED', 'Choose at most 93 days', 400, { fieldErrors: { from: 'Period too long' } });
    let trainerId = q.trainerId;
    if (trainerId === 'me') {
      const me = await this.prisma.db.staffMembership.findFirst({ where: { userId: ctx().userId! } });
      trainerId = me?.id ?? '00000000-0000-0000-0000-000000000000';
    }
    const where: Prisma.ClassSessionWhereInput = {
      startsAt: { gte: zonedDayStart(from, tz), lt: zonedDayStart(addDays(to, 1), tz) },
      // Cancelled sessions and archived classes only on request.
      ...(q.includeCancelled ? {} : { status: 'SCHEDULED', class: { status: 'ACTIVE' } }),
      ...(q.classId ? { classId: q.classId } : {}),
      ...(q.branchId ? { branchId: q.branchId } : {}),
      ...(trainerId ? { trainerId } : {}),
    };
    const rows = await this.prisma.db.classSession.findMany({
      where,
      include: { class: true, bookings: { select: { status: true } } },
      orderBy: { startsAt: 'asc' },
      take: 1000,
    });
    const trainers = await this.staffNames(rows.map((s) => s.trainerId));
    return { from, to, items: rows.map((s) => this.presentSession(s, trainers)) };
  }

  async getSession(id: string) {
    const s = await this.loadSession(id);
    const bookings = await this.prisma.db.classBooking.findMany({
      where: { sessionId: id },
      include: { member: { select: { id: true, fullName: true, memberNumber: true, phone: true } } },
      orderBy: { bookedAt: 'asc' },
    });
    const trainers = await this.staffNames([s.trainerId]);
    let position = 0;
    return {
      ...this.presentSession(s, trainers),
      bookings: bookings.map((b) => ({ ...this.presentBooking(b), waitlistPosition: b.status === 'WAITLISTED' ? ++position : null })),
    };
  }

  async updateSession(id: string, input: z.infer<typeof updateClassSessionSchema>) {
    const s = await this.loadSession(id);
    if (s.status === 'CANCELLED') throw new AppError('SESSION_CANCELLED', 'This session was cancelled', HttpStatus.CONFLICT);
    await this.assertTrainer(input.trainerId);
    const tz = currentTenant().timezone;
    const data: Prisma.ClassSessionUpdateInput = {};
    if (input.date || input.startTime || input.durationMinutes) {
      const local = toZonedIso(s.startsAt, tz);
      const startsAt = zonedDateTime(input.date ?? local.slice(0, 10), input.startTime ?? local.slice(11, 16), tz);
      const minutes = input.durationMinutes ?? Math.round((s.endsAt.getTime() - s.startsAt.getTime()) / 60_000);
      data.startsAt = startsAt;
      data.endsAt = new Date(startsAt.getTime() + minutes * 60_000);
    }
    if (input.capacity !== undefined) {
      const booked = s.bookings.filter((b) => b.status === 'BOOKED' || b.status === 'ATTENDED' || b.status === 'NO_SHOW').length;
      if (input.capacity != null && input.capacity < booked) {
        throw new AppError('CAPACITY_TOO_SMALL', `${booked} members are already booked — cancel some bookings first`, HttpStatus.CONFLICT, { fieldErrors: { capacity: `At least ${booked}` } });
      }
      data.capacity = input.capacity;
    }
    if (input.trainerId !== undefined) data.trainer = input.trainerId ? { connect: { id: input.trainerId } } : { disconnect: true };
    if (input.notes !== undefined) data.notes = input.notes;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.classSession.update({ where: { id }, data });
      // More places: move people up from the waitlist.
      await this.fillFromWaitlist(tx, id);
      await this.audit.log({ action: 'class.session_updated', entityType: 'ClassSession', entityId: id, summary: `Changed a "${s.class.name}" session`, after: input }, tx);
    });
    return this.getSession(id);
  }

  async cancelSession(id: string, reason: string) {
    const s = await this.loadSession(id);
    if (s.status === 'CANCELLED') throw new AppError('SESSION_CANCELLED', 'This session was already cancelled', HttpStatus.CONFLICT);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.classSession.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason } });
      const { count } = await tx.classBooking.updateMany({ where: { sessionId: id, status: { in: ['BOOKED', 'WAITLISTED'] } }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
      await this.audit.log(
        {
          action: 'class.session_cancelled',
          entityType: 'ClassSession',
          entityId: id,
          summary: `Cancelled "${s.class.name}" on ${toZonedIso(s.startsAt, currentTenant().timezone).slice(0, 16).replace('T', ' ')} (${count} booking${count === 1 ? '' : 's'} cancelled)`,
          reason,
        },
        tx,
      );
    });
    return this.getSession(id);
  }

  // ---------- Bookings ----------

  private presentBooking(b: ClassBooking & { member: { id: string; fullName: string; memberNumber: string; phone: string } }) {
    return {
      id: b.id,
      sessionId: b.sessionId,
      member: b.member,
      status: b.status,
      bookedAt: b.bookedAt,
      cancelledAt: b.cancelledAt,
      attendanceId: b.attendanceId,
    };
  }

  /** Gives free places to the waitlist, oldest booking first. */
  private async fillFromWaitlist(tx: ScopedTx, sessionId: string) {
    const s = await tx.classSession.findUniqueOrThrow({ where: { id: sessionId }, include: { bookings: { where: { status: { in: [...LIVE] } }, orderBy: { bookedAt: 'asc' } } } });
    if (s.capacity == null) {
      await tx.classBooking.updateMany({ where: { sessionId, status: 'WAITLISTED' }, data: { status: 'BOOKED' } });
      return;
    }
    const taken = s.bookings.filter((b) => b.status !== 'WAITLISTED').length;
    const free = s.capacity - taken;
    const next = s.bookings.filter((b) => b.status === 'WAITLISTED').slice(0, Math.max(0, free));
    if (next.length) await tx.classBooking.updateMany({ where: { id: { in: next.map((b) => b.id) } }, data: { status: 'BOOKED' } });
  }

  /**
   * Books a member (or puts them on the waitlist when full). Booking again after cancelling
   * reuses the row. Membership is not checked here — the door check happens at check-in — but
   * `covered` tells staff whether a membership covers the session day.
   */
  async book(sessionId: string, memberId: string) {
    const s = await this.loadSession(sessionId);
    if (s.status === 'CANCELLED') throw new AppError('SESSION_CANCELLED', 'This session was cancelled', HttpStatus.CONFLICT);
    if (s.class.status !== 'ACTIVE') throw new AppError('CLASS_ARCHIVED', `"${s.class.name}" is archived`, HttpStatus.CONFLICT);
    if (s.endsAt < new Date()) throw new AppError('SESSION_OVER', 'This session is already over', HttpStatus.CONFLICT);
    const member = await this.prisma.db.member.findUnique({ where: { id: memberId } });
    if (!member || member.mergedIntoId) throw notFound('Member');
    if (member.archivedAt) throw new AppError('MEMBER_ARCHIVED', 'Restore this member before booking', HttpStatus.CONFLICT);
    const day = dateInTimezone(s.startsAt, currentTenant().timezone);

    const booking = await this.prisma.db.$transaction(async (tx) => {
      // Lock the session so two last-place bookings can't both get it.
      await tx.$queryRaw`SELECT id FROM class_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
      const existing = await tx.classBooking.findUnique({ where: { sessionId_memberId: { sessionId, memberId } } });
      if (existing && existing.status !== 'CANCELLED') throw new AppError('ALREADY_BOOKED', `${member.fullName} is already ${existing.status === 'WAITLISTED' ? 'on the waitlist' : 'booked'}`, HttpStatus.CONFLICT);
      const taken = await tx.classBooking.count({ where: { sessionId, status: { in: ['BOOKED', 'ATTENDED', 'NO_SHOW'] } } });
      const status = s.capacity != null && taken >= s.capacity ? ('WAITLISTED' as const) : ('BOOKED' as const);
      const data = { status, bookedAt: new Date(), cancelledAt: null, attendanceId: null, bookedById: ctx().userId ?? null };
      const row = existing
        ? await tx.classBooking.update({ where: { id: existing.id }, data })
        : await tx.classBooking.create({ data: { tenantId: currentTenant().id, sessionId, memberId, ...data } });
      await this.audit.log(
        {
          action: status === 'WAITLISTED' ? 'class.waitlisted' : 'class.booked',
          entityType: 'Member',
          entityId: memberId,
          summary: `${status === 'WAITLISTED' ? 'Waitlisted' : 'Booked'} ${member.fullName} for "${s.class.name}" on ${day}`,
        },
        tx,
      );
      return row;
    });
    const covered = !!(await this.prisma.db.subscription.findFirst({
      where: { memberId, status: 'ACTIVE', startDate: { lte: toDbDate(day) }, endDate: { gte: toDbDate(day) } },
    }));
    const full = await this.prisma.db.classBooking.findUniqueOrThrow({ where: { id: booking.id }, include: { member: { select: { id: true, fullName: true, memberNumber: true, phone: true } } } });
    return { ...this.presentBooking(full), covered };
  }

  private async loadBooking(sessionId: string, bookingId: string) {
    const b = await this.prisma.db.classBooking.findUnique({
      where: { id: bookingId },
      include: { member: { select: { id: true, fullName: true, memberNumber: true, phone: true } }, session: { include: { class: true } } },
    });
    if (!b || b.sessionId !== sessionId) throw notFound('Booking');
    return b;
  }

  async cancelBooking(sessionId: string, bookingId: string) {
    const b = await this.loadBooking(sessionId, bookingId);
    if (b.status === 'CANCELLED') throw new AppError('ALREADY_CANCELLED', 'This booking was already cancelled', HttpStatus.CONFLICT);
    if (b.status === 'ATTENDED') throw new AppError('ALREADY_ATTENDED', 'This member already attended — undo their check-in instead', HttpStatus.CONFLICT);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM class_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
      await tx.classBooking.update({ where: { id: bookingId }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
      await this.fillFromWaitlist(tx, sessionId);
      await this.audit.log({ action: 'class.booking_cancelled', entityType: 'Member', entityId: b.memberId, summary: `Cancelled ${b.member.fullName}'s place in "${b.session.class.name}"` }, tx);
    });
    return this.getSession(sessionId);
  }

  /**
   * Marks a member attended. If they have not been let in at the door today, they are checked in
   * now under the gym's rules (a visit-pack visit is used); when the rules refuse, the booking is
   * left as it is and the door answer is returned so staff can act.
   */
  async attend(sessionId: string, bookingId: string, input: z.infer<typeof attendBookingSchema> = {}) {
    const b = await this.loadBooking(sessionId, bookingId);
    if (b.status === 'CANCELLED' || b.status === 'WAITLISTED') {
      throw new AppError('NOT_BOOKED', b.status === 'WAITLISTED' ? 'This member is on the waitlist, not booked' : 'This booking was cancelled', HttpStatus.CONFLICT);
    }
    if (b.status === 'ATTENDED') return { booking: this.presentBooking(b), checkIn: null };
    if (b.session.status === 'CANCELLED') throw new AppError('SESSION_CANCELLED', 'This session was cancelled', HttpStatus.CONFLICT);
    const tz = currentTenant().timezone;
    const day = dateInTimezone(b.session.startsAt, tz);
    const already = await this.prisma.db.attendanceRecord.findFirst({
      where: { memberId: b.memberId, allowed: true, voidedAt: null, checkedInAt: { gte: zonedDayStart(day, tz), lt: zonedDayStart(addDays(day, 1), tz) } },
      orderBy: { checkedInAt: 'desc' },
    });
    let checkIn: Awaited<ReturnType<AttendanceService['checkIn']>> | null = null;
    let attendanceId = already?.id ?? null;
    if (!already) {
      // Not let in yet today: check them in now (the door rules apply; staff may override).
      checkIn = await this.attendance.checkIn({ memberId: b.memberId, branchId: b.session.branchId ?? undefined, method: 'MANUAL', ...(input.override ? { override: input.override } : {}) });
      if (checkIn.outcome === 'REFUSED') return { booking: this.presentBooking(b), checkIn };
      attendanceId = checkIn.record.id;
    }
    const updated = await this.prisma.db.classBooking.update({
      where: { id: bookingId },
      data: { status: 'ATTENDED', attendanceId },
      include: { member: { select: { id: true, fullName: true, memberNumber: true, phone: true } } },
    });
    return { booking: this.presentBooking(updated), checkIn };
  }

  async noShow(sessionId: string, bookingId: string) {
    const b = await this.loadBooking(sessionId, bookingId);
    if (b.status !== 'BOOKED') throw new AppError('NOT_BOOKED', 'Only a booked member can be marked as not coming', HttpStatus.CONFLICT);
    const updated = await this.prisma.db.classBooking.update({
      where: { id: bookingId },
      data: { status: 'NO_SHOW' },
      include: { member: { select: { id: true, fullName: true, memberNumber: true, phone: true } } },
    });
    return this.presentBooking(updated);
  }

  /** A member's bookings from today on (or past ones with `past`). */
  async memberBookings(memberId: string, past: boolean) {
    const tz = currentTenant().timezone;
    const start = zonedDayStart(gymToday(), tz);
    const rows = await this.prisma.db.classBooking.findMany({
      where: { memberId, session: past ? { startsAt: { lt: start } } : { startsAt: { gte: start } } },
      include: { member: { select: { id: true, fullName: true, memberNumber: true, phone: true } }, session: { include: { class: true } } },
      orderBy: { session: { startsAt: past ? 'desc' : 'asc' } },
      take: 100,
    });
    return rows.map((b) => ({
      ...this.presentBooking(b),
      session: {
        id: b.session.id,
        className: b.session.class.name,
        startsAt: toZonedIso(b.session.startsAt, tz),
        endsAt: toZonedIso(b.session.endsAt, tz),
        status: b.session.status,
      },
    }));
  }
}
