import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma, type EventSignup, type GymEvent } from '@prisma/client';
import type { z } from 'zod';
import { dateTimeIn, isLanguage, type EventSignupStatus, type EventStatus, type gymEventSchema, type Language, type PostVisibility, type staffEventSignupSchema, type updateGymEventSchema } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { config } from '../common/config';
import { ctx, currentTenant } from '../common/request-context';
import { newToken, sha256 } from '../common/crypto';
import { StorageService } from '../files/storage.service';
import { MailService } from '../mail/mail.service';
import * as emails from '../mail/emails';
import { gymBrand } from '../mail/brand';
import { tenantLanguage } from '../mail/language';

type Tx = Prisma.TransactionClient;
type Person = { name: string; phone: string; email?: string | null; guests: number; note?: string | null; memberId?: string | null; language?: Language | null };
type Seats = { people: number; waitlisted: number };

const LIVE: EventSignupStatus[] = ['CONFIRMED', 'ATTENDED'];

/**
 * Events (open days, hikes, competitions) with sign-up: visitors from the public page, members
 * from their page, or staff. A full event keeps a waitlist; a cancellation moves the next people
 * up. Visitors get an email with a private cancel link. Works with or without a gym session (the
 * public page has none), so every query names the gym.
 */
@Injectable()
export class GymEventsService {
  private readonly log = new Logger('GymEvents');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly mail: MailService,
  ) {}

  private get db() {
    return this.prisma.system;
  }

  /** "Sat, 15 Nov 2026, 07:00" in gym time, in the reader's language. */
  when(e: Pick<GymEvent, 'startsAt'>, timezone: string, language: Language = 'en') {
    return dateTimeIn(e.startsAt, timezone, language);
  }

  /** The language of a sign-up's emails: theirs (page language), else the member's, else the gym's. */
  private async mailLanguage(s: Pick<EventSignup, 'tenantId' | 'language' | 'memberId'>): Promise<Language> {
    if (isLanguage(s.language)) return s.language;
    if (s.memberId) {
      const m = await this.db.member.findUnique({ where: { id: s.memberId }, select: { language: true } });
      if (isLanguage(m?.language)) return m.language;
    }
    return tenantLanguage(this.db, s.tenantId);
  }

  private deadline(e: Pick<GymEvent, 'signupDeadline' | 'startsAt'>) {
    return e.signupDeadline ?? e.startsAt;
  }

  /** People holding a place (sign-ups + guests) and how many wait. */
  async seats(eventIds: string[], db: Tx | PrismaService['system'] = this.db): Promise<Map<string, Seats>> {
    const rows = eventIds.length
      ? await db.eventSignup.groupBy({
          by: ['eventId', 'status'],
          where: { eventId: { in: eventIds }, status: { in: [...LIVE, 'WAITLISTED'] } },
          _count: { _all: true },
          _sum: { guests: true },
        })
      : [];
    const map = new Map<string, Seats>(eventIds.map((id) => [id, { people: 0, waitlisted: 0 }]));
    for (const r of rows) {
      const s = map.get(r.eventId)!;
      if (r.status === 'WAITLISTED') s.waitlisted += r._count._all;
      else s.people += r._count._all + (r._sum.guests ?? 0);
    }
    return map;
  }

  /** What anyone may see about an event. */
  presentPublic(e: GymEvent & { branch?: { name: string } | null }, seats: Seats, image: (path: string) => string) {
    const now = new Date();
    const spotsLeft = e.capacity == null ? null : Math.max(0, e.capacity - seats.people);
    return {
      id: e.id,
      title: e.title,
      description: e.description,
      location: e.location,
      branchName: e.branch?.name ?? null,
      startsAt: e.startsAt,
      endsAt: e.endsAt,
      coverUrl: e.coverPath ? image(e.coverPath) : null,
      price: e.price,
      capacity: e.capacity,
      /** null = no limit. */
      spotsLeft,
      /** Full: new sign-ups go on the waitlist. */
      full: spotsLeft === 0,
      signupOpen: e.status === 'PUBLISHED' && now < this.deadline(e),
      signupDeadline: this.deadline(e),
      maxGuests: e.maxGuests,
      visibility: e.visibility as PostVisibility,
    };
  }

  private presentSignup(s: EventSignup, members: Map<string, { id: string; fullName: string; memberNumber: string }>) {
    return {
      id: s.id,
      name: s.name,
      phone: s.phone,
      email: s.email,
      guests: s.guests,
      note: s.note,
      status: s.status as EventSignupStatus,
      source: s.source as 'PUBLIC' | 'MEMBER' | 'STAFF',
      /** The member this is (signed up from the member page, or same phone). */
      member: s.memberId ? (members.get(s.memberId) ?? null) : null,
      createdAt: s.createdAt,
    };
  }

  // ---------- Signing up ----------

  /**
   * Books a place (or the waitlist) inside a transaction that locks the event row, so two people
   * cannot both take the last place.
   */
  async signUp(
    tenantId: string,
    eventId: string,
    p: Person,
    source: 'PUBLIC' | 'MEMBER' | 'STAFF',
    opts: { visibility: PostVisibility[]; force?: boolean; ip?: string | null },
  ) {
    const tenant = await this.db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true, timezone: true } });
    const result = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM gym_events WHERE id = ${eventId}::uuid FOR UPDATE`;
      const e = await tx.gymEvent.findFirst({ where: { id: eventId, tenantId } });
      if (!e || e.status === 'DRAFT' || !opts.visibility.includes(e.visibility as PostVisibility)) throw notFound('Event');
      if (e.status === 'CANCELLED') throw new AppError('EVENT_CANCELLED', 'This event was cancelled', HttpStatus.CONFLICT);
      if (!opts.force && new Date() >= this.deadline(e)) throw new AppError('SIGNUP_CLOSED', 'Sign-up for this event has closed', HttpStatus.CONFLICT);
      if (p.guests > e.maxGuests && !opts.force) {
        throw new AppError(
          'TOO_MANY_GUESTS',
          e.maxGuests ? `You can bring at most ${e.maxGuests} guest${e.maxGuests === 1 ? '' : 's'}` : 'Guests are not allowed for this event',
          400,
          { fieldErrors: { guests: `At most ${e.maxGuests}` } },
        );
      }
      const already = await tx.eventSignup.findFirst({ where: { eventId, phone: p.phone, status: { not: 'CANCELLED' } } });
      if (already)
        throw new AppError(
          'ALREADY_SIGNED_UP',
          already.status === 'WAITLISTED' ? 'You are already on the waitlist' : 'You are already signed up',
          HttpStatus.CONFLICT,
          { status: already.status },
        );
      // A visitor with a member's phone number is that member.
      const memberId =
        p.memberId ??
        (await tx.member.findFirst({ where: { tenantId, phone: p.phone, archivedAt: null, mergedIntoId: null }, select: { id: true } }))?.id ??
        null;
      const seats = (await this.seats([eventId], tx)).get(eventId)!;
      const fits = e.capacity == null || seats.people + 1 + p.guests <= e.capacity;
      const status: EventSignupStatus = fits || opts.force ? 'CONFIRMED' : 'WAITLISTED';
      const token = source === 'PUBLIC' ? newToken() : null;
      const row = await tx.eventSignup.create({
        data: {
          tenantId,
          eventId,
          memberId,
          name: p.name,
          phone: p.phone,
          email: p.email ?? null,
          guests: p.guests,
          note: p.note ?? null,
          language: p.language ?? null,
          status,
          source,
          cancelHash: token ? sha256(token) : null,
          ip: opts.ip ?? null,
        },
      });
      return { e, row, token };
    });
    const cancelUrl = result.token ? `${config.webOrigin}/events/cancel?token=${result.token}` : null;
    if (result.row.email) {
      const brand = await gymBrand(this.db, tenantId);
      const language = await this.mailLanguage(result.row);
      await this.mail.send({
        to: { email: result.row.email, name: result.row.name },
        category: 'event-signup',
        ...emails.eventSignup({
          language,
          brand,
          name: result.row.name,
          gymName: tenant.name,
          title: result.e.title,
          when: this.when(result.e, tenant.timezone, language),
          where: result.e.location,
          waitlisted: result.row.status === 'WAITLISTED',
          guests: result.row.guests,
          cancelUrl,
        }),
      });
    }
    return { signup: result.row, event: result.e, cancelUrl };
  }

  /** Cancels a sign-up and moves waitlisted people up while places allow (first come, first served). */
  async cancelSignup(tenantId: string, signupId: string, by: string) {
    const tenant = await this.db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true, timezone: true } });
    const { e, promoted } = await this.db.$transaction(async (tx) => {
      const s = await tx.eventSignup.findFirst({ where: { id: signupId, tenantId } });
      if (!s) throw notFound('Sign-up');
      if (s.status === 'CANCELLED') throw new AppError('ALREADY_CANCELLED', 'This sign-up was already cancelled', HttpStatus.CONFLICT);
      await tx.$queryRaw`SELECT 1 FROM gym_events WHERE id = ${s.eventId}::uuid FOR UPDATE`;
      await tx.eventSignup.update({ where: { id: s.id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
      const ev = await tx.gymEvent.findUniqueOrThrow({ where: { id: s.eventId } });
      return { e: ev, promoted: ev.status === 'PUBLISHED' ? await this.promote(tx, ev) : [] };
    });
    this.log.log(`Sign-up ${signupId} cancelled by ${by}${promoted.length ? `, ${promoted.length} moved up from the waitlist` : ''}`);
    await this.tellPromoted(tenant, e, promoted);
  }

  /** Waitlisted people who now fit become CONFIRMED, oldest first; stops at the first who does not fit. */
  private async promote(tx: Tx, e: GymEvent) {
    const waiting = await tx.eventSignup.findMany({ where: { eventId: e.id, status: 'WAITLISTED' }, orderBy: { createdAt: 'asc' } });
    const seats = (await this.seats([e.id], tx)).get(e.id)!;
    let people = seats.people;
    const promoted: EventSignup[] = [];
    for (const w of waiting) {
      if (e.capacity != null && people + 1 + w.guests > e.capacity) break;
      promoted.push(await tx.eventSignup.update({ where: { id: w.id }, data: { status: 'CONFIRMED' } }));
      people += 1 + w.guests;
    }
    return promoted;
  }

  private async tellPromoted(tenant: { name: string; timezone: string }, e: GymEvent, promoted: EventSignup[]) {
    const brand = promoted.some((s) => s.email) ? await gymBrand(this.db, e.tenantId) : undefined;
    for (const s of promoted) {
      if (!s.email) continue;
      // A fresh cancel link (the old one still works: it is the same sign-up).
      const token = s.source === 'PUBLIC' ? newToken() : null;
      if (token) await this.db.eventSignup.update({ where: { id: s.id }, data: { cancelHash: sha256(token) } });
      const language = await this.mailLanguage(s);
      await this.mail.send({
        to: { email: s.email, name: s.name },
        category: 'event-promoted',
        ...emails.eventPromoted({
          language,
          brand,
          name: s.name,
          gymName: tenant.name,
          title: e.title,
          when: this.when(e, tenant.timezone, language),
          where: e.location,
          cancelUrl: token ? `${config.webOrigin}/events/cancel?token=${token}` : null,
        }),
      });
    }
  }

  /** A visitor cancels with the token from their email link. */
  async cancelByToken(token: string) {
    const s = await this.db.eventSignup.findUnique({ where: { cancelHash: sha256(token) }, include: { event: { select: { title: true, startsAt: true } } } });
    if (!s || s.status === 'CANCELLED') throw new AppError('LINK_INVALID', 'This link is not valid any more (maybe it was already used)', HttpStatus.NOT_FOUND);
    if (s.event.startsAt < new Date()) throw new AppError('EVENT_STARTED', 'The event has already started', HttpStatus.CONFLICT);
    await this.cancelSignup(s.tenantId, s.id, 'the visitor');
    return { cancelled: true as const, event: { title: s.event.title, startsAt: s.event.startsAt } };
  }

  // ---------- Staff ----------

  private staffUrl = (path: string) => `/api/files/${path}`;

  private async loadEvent(id: string) {
    const e = await this.db.gymEvent.findFirst({ where: { id, tenantId: currentTenant().id }, include: { branch: { select: { name: true } } } });
    if (!e) throw notFound('Event');
    return e;
  }

  private presentStaff(e: GymEvent & { branch?: { name: string } | null }, seats: Seats, counts: Partial<Record<EventSignupStatus, number>>) {
    return {
      ...this.presentPublic(e, seats, this.staffUrl),
      branchId: e.branchId,
      status: e.status as EventStatus,
      cancelReason: e.cancelReason,
      /** People holding a place (incl. guests), and sign-ups by status. */
      people: seats.people,
      signups: {
        confirmed: counts.CONFIRMED ?? 0,
        waitlisted: counts.WAITLISTED ?? 0,
        attended: counts.ATTENDED ?? 0,
        noShow: counts.NO_SHOW ?? 0,
        cancelled: counts.CANCELLED ?? 0,
      },
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
    };
  }

  private async counts(ids: string[]) {
    const rows = ids.length ? await this.db.eventSignup.groupBy({ by: ['eventId', 'status'], where: { eventId: { in: ids } }, _count: { _all: true } }) : [];
    const map = new Map<string, Partial<Record<EventSignupStatus, number>>>();
    for (const r of rows) map.set(r.eventId, { ...(map.get(r.eventId) ?? {}), [r.status]: r._count._all });
    return map;
  }

  async list(when: 'upcoming' | 'past' | 'all') {
    const now = new Date();
    const rows = await this.db.gymEvent.findMany({
      where: { tenantId: currentTenant().id, ...(when === 'upcoming' ? { endsAt: { gte: now } } : when === 'past' ? { endsAt: { lt: now } } : {}) },
      orderBy: { startsAt: when === 'past' ? 'desc' : 'asc' },
      take: 200,
      include: { branch: { select: { name: true } } },
    });
    const ids = rows.map((r) => r.id);
    const [seats, counts] = await Promise.all([this.seats(ids), this.counts(ids)]);
    return rows.map((e) => this.presentStaff(e, seats.get(e.id)!, counts.get(e.id) ?? {}));
  }

  async get(id: string) {
    const e = await this.loadEvent(id);
    const [seats, counts, signups] = await Promise.all([
      this.seats([id]),
      this.counts([id]),
      this.db.eventSignup.findMany({ where: { eventId: id }, orderBy: [{ createdAt: 'asc' }] }),
    ]);
    const memberIds = [...new Set(signups.map((s) => s.memberId).filter((x): x is string => !!x))];
    const members = new Map(
      (memberIds.length
        ? await this.db.member.findMany({
            where: { id: { in: memberIds }, tenantId: currentTenant().id },
            select: { id: true, fullName: true, memberNumber: true },
          })
        : []
      ).map((m) => [m.id, m]),
    );
    return { ...this.presentStaff(e, seats.get(id)!, counts.get(id) ?? {}), signupList: signups.map((s) => this.presentSignup(s, members)) };
  }

  private async assertBranch(branchId: string | null | undefined) {
    if (branchId && !(await this.db.branch.findFirst({ where: { id: branchId, tenantId: currentTenant().id }, select: { id: true } }))) {
      throw new AppError('VALIDATION_FAILED', 'Unknown branch', 400, { fieldErrors: { branchId: 'Unknown branch' } });
    }
  }

  async create(input: z.infer<typeof gymEventSchema>) {
    await this.assertBranch(input.branchId);
    const e = await this.db.gymEvent.create({
      data: {
        tenantId: currentTenant().id,
        title: input.title,
        description: input.description,
        location: input.location ?? null,
        branchId: input.branchId ?? null,
        startsAt: new Date(input.startsAt),
        endsAt: new Date(input.endsAt),
        capacity: input.capacity ?? null,
        price: input.price,
        signupDeadline: input.signupDeadline ? new Date(input.signupDeadline) : null,
        maxGuests: input.maxGuests,
        visibility: input.visibility,
        status: input.status,
        createdById: ctx().userId ?? null,
      },
    });
    await this.audit.log({
      action: 'page.event_created',
      entityType: 'GymEvent',
      entityId: e.id,
      summary: `Created the event "${e.title}"${e.status === 'PUBLISHED' ? ' (published)' : ''}`,
    });
    return this.get(e.id);
  }

  async update(id: string, input: z.infer<typeof updateGymEventSchema>) {
    const e = await this.loadEvent(id);
    if (e.status === 'CANCELLED') throw new AppError('EVENT_CANCELLED', 'This event was cancelled', HttpStatus.CONFLICT);
    if (input.branchId !== undefined) await this.assertBranch(input.branchId);
    const startsAt = input.startsAt ? new Date(input.startsAt) : e.startsAt;
    const endsAt = input.endsAt ? new Date(input.endsAt) : e.endsAt;
    if (endsAt <= startsAt) throw new AppError('VALIDATION_FAILED', 'The end must be after the start', 400, { fieldErrors: { endsAt: 'Before the start' } });
    if (input.status === 'DRAFT' && e.status === 'PUBLISHED' && (await this.db.eventSignup.count({ where: { eventId: id, status: { not: 'CANCELLED' } } }))) {
      throw new AppError('HAS_SIGNUPS', 'People already signed up — cancel the event instead', HttpStatus.CONFLICT);
    }
    const promoted = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM gym_events WHERE id = ${id}::uuid FOR UPDATE`;
      const u = await tx.gymEvent.update({
        where: { id },
        data: {
          ...(input.title ? { title: input.title } : {}),
          ...(input.description ? { description: input.description } : {}),
          ...(input.location !== undefined ? { location: input.location ?? null } : {}),
          ...(input.branchId !== undefined ? { branchId: input.branchId ?? null } : {}),
          startsAt,
          endsAt,
          ...(input.capacity !== undefined ? { capacity: input.capacity ?? null } : {}),
          ...(input.price !== undefined ? { price: input.price } : {}),
          ...(input.signupDeadline !== undefined ? { signupDeadline: input.signupDeadline ? new Date(input.signupDeadline) : null } : {}),
          ...(input.maxGuests !== undefined ? { maxGuests: input.maxGuests } : {}),
          ...(input.visibility ? { visibility: input.visibility } : {}),
          ...(input.status ? { status: input.status } : {}),
        },
      });
      // More places (or no limit any more): the waitlist moves up.
      return u.status === 'PUBLISHED' ? this.promote(tx, u) : [];
    });
    await this.audit.log({
      action: 'page.event_updated',
      entityType: 'GymEvent',
      entityId: id,
      summary: `Updated the event "${e.title}"${promoted.length ? `; ${promoted.length} moved up from the waitlist` : ''}`,
    });
    if (promoted.length) {
      const tenant = await this.db.tenant.findUniqueOrThrow({ where: { id: currentTenant().id }, select: { name: true, timezone: true } });
      await this.tellPromoted(tenant, await this.db.gymEvent.findUniqueOrThrow({ where: { id } }), promoted);
    }
    return this.get(id);
  }

  /** Cancels the event and every sign-up; people with an email are told. */
  async cancel(id: string, reason: string) {
    const e = await this.loadEvent(id);
    if (e.status === 'CANCELLED') throw new AppError('EVENT_CANCELLED', 'This event was already cancelled', HttpStatus.CONFLICT);
    const tenant = await this.db.tenant.findUniqueOrThrow({ where: { id: currentTenant().id }, select: { name: true, timezone: true } });
    const affected = await this.db.eventSignup.findMany({ where: { eventId: id, status: { in: ['CONFIRMED', 'WAITLISTED'] } } });
    await this.db.$transaction([
      this.db.gymEvent.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason } }),
      this.db.eventSignup.updateMany({
        where: { eventId: id, status: { in: ['CONFIRMED', 'WAITLISTED'] } },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      }),
    ]);
    await this.audit.log({
      action: 'page.event_cancelled',
      entityType: 'GymEvent',
      entityId: id,
      summary: `Cancelled the event "${e.title}" (${affected.length} sign-ups)`,
      reason,
    });
    if (e.status === 'PUBLISHED') {
      const brand = await gymBrand(this.db, e.tenantId);
      for (const s of affected) {
        if (!s.email) continue;
        const language = await this.mailLanguage(s);
        await this.mail.send({
          to: { email: s.email, name: s.name },
          category: 'event-cancelled',
          ...emails.eventCancelled({ language, brand, name: s.name, gymName: tenant.name, title: e.title, when: this.when(e, tenant.timezone, language), reason }),
        });
      }
    }
    return this.get(id);
  }

  /** Only a draft (nobody saw it) can be deleted; published events are cancelled instead. */
  async remove(id: string) {
    const e = await this.loadEvent(id);
    if (e.status !== 'DRAFT') throw new AppError('NOT_DRAFT', 'Only a draft can be deleted — cancel the event instead', HttpStatus.CONFLICT);
    await this.db.gymEvent.delete({ where: { id } });
    await this.storage.remove(e.coverPath);
    return { id, deleted: true as const };
  }

  async cover(id: string, file: Express.Multer.File | undefined) {
    const e = await this.loadEvent(id);
    const path = await this.storage.saveImage(currentTenant().id, file, 'cover');
    await this.db.gymEvent.update({ where: { id }, data: { coverPath: path } });
    await this.storage.remove(e.coverPath);
    return this.get(id);
  }

  async staffSignup(id: string, input: z.infer<typeof staffEventSignupSchema>) {
    const tenantId = currentTenant().id;
    let person: Person;
    if (input.memberId) {
      const m = await this.db.member.findFirst({ where: { id: input.memberId, tenantId }, select: { id: true, fullName: true, phone: true, email: true } });
      if (!m) throw notFound('Member');
      person = { name: m.fullName, phone: m.phone, email: input.email ?? m.email, guests: input.guests, note: input.note, memberId: m.id };
    } else person = { name: input.name!, phone: input.phone!, email: input.email, guests: input.guests, note: input.note };
    await this.signUp(tenantId, id, person, 'STAFF', { visibility: ['PUBLIC', 'MEMBERS'], force: input.force });
    await this.audit.log({ action: 'page.event_signup_added', entityType: 'GymEvent', entityId: id, summary: `Signed ${person.name} up for an event` });
    return this.get(id);
  }

  async setAttendance(id: string, signupId: string, status: 'ATTENDED' | 'NO_SHOW' | 'CONFIRMED') {
    await this.loadEvent(id);
    const s = await this.db.eventSignup.findFirst({ where: { id: signupId, eventId: id } });
    if (!s) throw notFound('Sign-up');
    if (s.status === 'CANCELLED' || s.status === 'WAITLISTED') throw new AppError('NOT_BOOKED', 'Only someone with a place can be marked', HttpStatus.CONFLICT);
    await this.db.eventSignup.update({ where: { id: signupId }, data: { status } });
    return this.get(id);
  }

  async staffCancelSignup(id: string, signupId: string) {
    await this.loadEvent(id);
    const s = await this.db.eventSignup.findFirst({ where: { id: signupId, eventId: id } });
    if (!s) throw notFound('Sign-up');
    await this.cancelSignup(currentTenant().id, signupId, 'staff');
    await this.audit.log({ action: 'page.event_signup_cancelled', entityType: 'GymEvent', entityId: id, summary: `Cancelled ${s.name}'s sign-up` });
    return this.get(id);
  }

  // ---------- Member page ----------

  /** Upcoming published events (public and members-only), with the member's own sign-up. */
  async memberEvents(memberId: string, image: (path: string) => string) {
    const tenantId = currentTenant().id;
    const rows = await this.db.gymEvent.findMany({
      where: { tenantId, status: 'PUBLISHED', endsAt: { gt: new Date() } },
      orderBy: { startsAt: 'asc' },
      take: 50,
      include: { branch: { select: { name: true } } },
    });
    const ids = rows.map((r) => r.id);
    const [seats, mine] = await Promise.all([
      this.seats(ids),
      this.db.eventSignup.findMany({ where: { eventId: { in: ids }, memberId, status: { not: 'CANCELLED' } } }),
    ]);
    const byEvent = new Map(mine.map((s) => [s.eventId, s]));
    return rows.map((e) => {
      const s = byEvent.get(e.id);
      return { ...this.presentPublic(e, seats.get(e.id)!, image), mySignup: s ? { id: s.id, status: s.status as EventSignupStatus, guests: s.guests } : null };
    });
  }

  async memberSignUp(memberId: string, eventId: string, input: { guests: number; note?: string | null }) {
    const m = await this.db.member.findFirstOrThrow({
      where: { id: memberId, tenantId: currentTenant().id },
      select: { fullName: true, phone: true, email: true, archivedAt: true },
    });
    if (m.archivedAt) throw new AppError('MEMBER_ARCHIVED', 'Please contact the gym', HttpStatus.CONFLICT);
    const r = await this.signUp(
      currentTenant().id,
      eventId,
      { name: m.fullName, phone: m.phone, email: m.email, guests: input.guests, note: input.note, memberId },
      'MEMBER',
      { visibility: ['PUBLIC', 'MEMBERS'] },
    );
    return { status: r.signup.status as 'CONFIRMED' | 'WAITLISTED' };
  }

  async memberCancel(memberId: string, eventId: string) {
    const s = await this.db.eventSignup.findFirst({ where: { eventId, memberId, tenantId: currentTenant().id, status: { in: ['CONFIRMED', 'WAITLISTED'] } } });
    if (!s) throw notFound('Sign-up');
    await this.cancelSignup(currentTenant().id, s.id, 'the member');
    return { cancelled: true as const };
  }
}
