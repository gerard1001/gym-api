import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type AttendanceRecord, type MemberFreeze, type Subscription } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  dateInTimezone,
  diffDays,
  formatMoney,
  type addPastVisitSchema,
  type attendanceListQuerySchema,
  type CalendarDate,
  type checkInSchema,
  type offlineScanSchema,
  type offlineSyncSchema,
  type OfflineScanResult,
  type DoorPolicy,
  type DoorStatus,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday, hasPermission } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { zonedDayStart } from '../common/tz';
import { sha256 } from '../common/crypto';
import { isCardCode, verifyCardCode } from '../member-auth/member-card';
import { EventsService } from '../events/events.service';
import { BranchesService } from '../branches/branches.service';
import { ACTIVE_FREEZES, freezeOn, memberBalances, summarize } from '../members/membership.util';
import { openingState, type OpeningState } from './opening-hours';
import { fromDbTime } from '../common/db-values';

/** Repeated check-ins within this window count once (a double scan, or scan + manual). */
const REPEAT_WINDOW_MS = 10 * 60_000;
/** How late an offline scan can still be uploaded. */
const OFFLINE_MAX_HOURS = 72;
const OPEN: OpeningState = { state: 'OPEN', message: null };
/** How far back a missed visit can be added. */
const PAST_VISIT_MAX_DAYS = 60;

type Sub = Subscription & { freezes: MemberFreeze[] };
type Door = {
  status: DoorStatus;
  /** Let in (possibly with a warning) under the gym's rules, before any override. */
  allowed: boolean;
  warning: boolean;
  /** The gym's rule blocks; staff with attendance.override can still let them in. */
  blocked: boolean;
  message: string;
  /** The membership the visit counts on. */
  subscription: Sub | null;
  /** Everything worth knowing, whatever the gym's rules (membership, balance, opening). */
  issues: DoorStatus[];
  /** Sell / renew a membership would help (not covered, used up, ending soon). */
  renew: boolean;
  /** Taking a payment would help (owes money). */
  recordPayment: boolean;
};

type Policies = { expired: DoorPolicy; owing: DoorPolicy; hours: DoorPolicy; graceMinutes: number };

const MEMBER_FOR_DOOR = {
  subscriptions: { where: { status: { not: 'CANCELLED' as const } }, orderBy: { endDate: 'desc' as const }, include: ACTIVE_FREEZES },
};

@Injectable()
export class AttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly branches: BranchesService,
    private readonly events: EventsService,
  ) {}

  // ---------- Who is at the door ----------

  /** Member from a QR code (only live codes; the code's last use is noted). */
  /** `at` = when it was scanned (offline uploads); the code must have been valid then. */
  private async memberIdFromQr(qr: string, at?: Date) {
    if (isCardCode(qr)) return this.memberIdFromAppCard(qr, at);
    const code = await this.prisma.db.memberQrCode.findUnique({ where: { tokenHash: sha256(qr.trim()) } });
    const live = code && (at ? code.createdAt <= at && (!code.revokedAt || code.revokedAt > at) : !code.revokedAt);
    if (!code || !live) throw new AppError('QR_INVALID', 'This QR code is not valid. Search the member by name instead.', HttpStatus.NOT_FOUND);
    if (!at) await this.prisma.db.memberQrCode.update({ where: { id: code.id }, data: { lastUsedAt: new Date() } });
    return code.memberId;
  }

  /** The app's rotating card (GPA1…): signature, time, the device still signed in, this gym. */
  private async memberIdFromAppCard(qr: string, at?: Date) {
    const when = at ?? new Date();
    const check = verifyCardCode(qr, when.getTime());
    if (!check.ok) {
      if (check.reason === 'EXPIRED') {
        throw new AppError('QR_EXPIRED', 'This code has expired (it changes every 30 seconds). Ask the member to show their card again.', HttpStatus.NOT_FOUND);
      }
      throw new AppError('QR_INVALID', 'This QR code is not valid. Search the member by name instead.', HttpStatus.NOT_FOUND);
    }
    const session = await this.prisma.system.memberSession.findUnique({ where: { id: check.sessionId }, select: { phone: true, createdAt: true, revokedAt: true, expiresAt: true } });
    if (!session || session.createdAt > when || (session.revokedAt && session.revokedAt <= when) || session.expiresAt < when) {
      throw new AppError('QR_INVALID', 'This phone was signed out of GymPin. Ask the member to sign in again, or search by name.', HttpStatus.NOT_FOUND);
    }
    const m = await this.prisma.system.member.findUnique({ where: { id: check.memberId }, select: { tenantId: true, phone: true, archivedAt: true, mergedIntoId: true } });
    if (!m || m.tenantId !== currentTenant().id) throw new AppError('QR_INVALID', 'This card is for another gym.', HttpStatus.NOT_FOUND);
    // The number changed on the member's record since this phone signed in.
    if (m.phone !== session.phone || m.mergedIntoId) throw new AppError('QR_INVALID', 'This card is out of date. Ask the member to sign in again, or search by name.', HttpStatus.NOT_FOUND);
    return check.memberId;
  }

  private async loadMember(memberId: string) {
    const member = await this.prisma.db.member.findUnique({ where: { id: memberId }, include: MEMBER_FOR_DOOR });
    if (!member) throw notFound('Member');
    if (member.mergedIntoId) throw new AppError('MEMBER_MERGED', 'This record was merged into another member');
    return member;
  }

  /**
   * Can this member come in today, and on which membership? An unlimited membership is used before
   * a visit pack, so visits are not spent while one covers the day. Then the gym's rules apply:
   * not covered (expired, frozen, no visits left, not started) → checkInWhenExpired; owing →
   * checkInWhenOwing. The stricter one wins.
   */
  private door(subs: Sub[], balance: number, today: CalendarDate, expiringSoonDays: number, policies: Policies, opening: OpeningState): Door {
    const currency = currentTenant().currency;
    const covering = subs.filter((s) => s.status === 'ACTIVE' && fromDbDate(s.startDate) <= today && fromDbDate(s.endDate) >= today);
    const notFrozen = covering.filter((s) => !freezeOn(s.freezes, today));
    const unlimited = notFrozen.find((s) => s.pricingKind !== 'VISIT_PACK' || s.visitLimit == null);
    const pack = notFrozen.find((s) => s.pricingKind === 'VISIT_PACK' && s.visitLimit != null && s.visitsUsed < s.visitLimit);
    const usable = unlimited ?? pack ?? null;

    // Coverage: what today looks like before the gym's rules.
    let status: DoorStatus;
    let message: string;
    if (usable) {
      const summary = summarize(subs, today, expiringSoonDays);
      const name = usable.priceOptionName && usable.priceOptionName !== usable.planName ? `${usable.planName} (${usable.priceOptionName})` : usable.planName;
      // "Expiring soon" is about period memberships; a day pass always ends today.
      status = summary.status === 'EXPIRING_SOON' && usable.pricingKind === 'PERIOD' ? 'EXPIRING_SOON' : 'ACTIVE';
      if (usable.pricingKind === 'DAY_PASS') {
        message = `${name}: today`;
      } else if (usable === pack) {
        const after = usable.visitLimit! - usable.visitsUsed - 1;
        message = `${name}: ${after} visit${after === 1 ? '' : 's'} left after today`;
      } else {
        const days = summary.daysLeft ?? 0;
        message = days === 0 ? `${name}: last day today` : `${name}: ${days} day${days === 1 ? '' : 's'} left`;
      }
    } else if (covering.some((s) => freezeOn(s.freezes, today)) || subs.some((s) => s.status === 'SUSPENDED' && fromDbDate(s.startDate) <= today)) {
      status = 'FROZEN';
      message = 'Membership is frozen — end the freeze to train today';
    } else if (covering.some((s) => s.pricingKind === 'VISIT_PACK')) {
      status = 'VISITS_USED_UP';
      message = 'All visits on the pack are used — sell a new one';
    } else {
      const upcoming = subs.filter((s) => fromDbDate(s.startDate) > today).sort((a, b) => (a.startDate < b.startDate ? -1 : 1))[0];
      const last = subs.filter((s) => fromDbDate(s.endDate) < today)[0]; // ordered by end date, latest first
      if (upcoming) {
        status = 'UPCOMING';
        message = `Membership starts ${fromDbDate(upcoming.startDate)}`;
      } else if (last) {
        status = 'EXPIRED';
        const ago = diffDays(fromDbDate(last.endDate), today);
        message = `Expired ${ago} day${ago === 1 ? '' : 's'} ago (${last.planName})`;
      } else {
        status = 'NO_MEMBERSHIP';
        message = 'No membership — sell one or a day pass';
      }
    }

    // The gym's rules: not covered → checkInWhenExpired; owing → checkInWhenOwing; closed →
    // checkInOutsideHours. The strictest wins.
    const owes = balance > 0 ? `Owes ${formatMoney(balance, currency)}` : null;
    const closed = opening.state !== 'OPEN';
    const rank: Record<DoorPolicy, number> = { ALLOW: 0, WARN: 1, BLOCK: 2 };
    const coverPolicy: DoorPolicy = usable ? 'ALLOW' : policies.expired;
    const owingPolicy: DoorPolicy = owes ? policies.owing : 'ALLOW';
    const hoursPolicy: DoorPolicy = closed ? policies.hours : 'ALLOW';
    const policy = [coverPolicy, owingPolicy, hoursPolicy].reduce((a, b) => (rank[b] > rank[a] ? b : a));
    // Status shown: the reason that decided it (owing / closed only when stricter than the membership).
    const shownStatus: DoorStatus =
      closed && rank[hoursPolicy] > rank[coverPolicy] && rank[hoursPolicy] >= rank[owingPolicy]
        ? (opening.state as 'OUTSIDE_HOURS' | 'CLOSED')
        : owes && rank[owingPolicy] > rank[coverPolicy]
          ? 'OWING'
          : status;
    const parts = [closed ? opening.message : null, message, owes].filter((x): x is string => !!x);
    const issues: DoorStatus[] = [
      ...(status !== 'ACTIVE' ? [status] : []),
      ...(owes ? (['OWING'] as const) : []),
      ...(closed ? [opening.state as 'OUTSIDE_HOURS' | 'CLOSED'] : []),
    ];
    return {
      issues,
      renew: ['EXPIRED', 'NO_MEMBERSHIP', 'VISITS_USED_UP', 'EXPIRING_SOON'].includes(status),
      recordPayment: !!owes,
      status: shownStatus,
      allowed: policy !== 'BLOCK',
      // Anything worth a second look: a rule that warns, not covered, owing, or closed.
      warning: policy === 'WARN' || !usable || !!owes || closed || status === 'EXPIRING_SOON',
      blocked: policy === 'BLOCK',
      message: parts.join(' · '),
      subscription: usable,
    };
  }

  /** The gym's door rules (read per check-in, not cached on the shared service). */
  private async policies(): Promise<Policies> {
    const t = await this.prisma.system.tenant.findUniqueOrThrow({
      where: { id: currentTenant().id },
      select: { checkInWhenExpired: true, checkInWhenOwing: true, checkInOutsideHours: true, checkInGraceMinutes: true },
    });
    return { expired: t.checkInWhenExpired, owing: t.checkInWhenOwing, hours: t.checkInOutsideHours, graceMinutes: t.checkInGraceMinutes };
  }

  /** Open or closed right now at one branch (no hours set: open). */
  private async openingAt(branchId: string, graceMinutes: number): Promise<OpeningState> {
    const now = new Date();
    const [hours, closures] = await Promise.all([
      this.prisma.db.branchOperatingHours.findMany({ where: { branchId } }),
      this.prisma.db.branchClosure.findMany({ where: { branchId, startsAt: { lte: now }, endsAt: { gt: now } } }),
    ]);
    return openingState(
      now,
      currentTenant().timezone,
      hours.map((h) => ({ dayOfWeek: h.dayOfWeek, opensAt: fromDbTime(h.opensAt), closesAt: fromDbTime(h.closesAt), isClosed: h.isClosed })),
      closures.map((c) => ({ name: c.name, startsAt: c.startsAt, endsAt: c.endsAt })),
      graceMinutes,
    );
  }

  /**
   * Where the check-in happens: the desk's branch if sent, else the staff member's branch, else the
   * member's home branch, else the gym's only active branch. null = unknown (several branches).
   */
  private async resolveBranch(deskBranchId: string | undefined, memberBranchId: string | null): Promise<string | null> {
    const c = ctx();
    const staff = c.staffMembershipId
      ? await this.prisma.db.staffMembership.findUnique({ where: { id: c.staffMembershipId }, select: { branch: { select: { id: true, name: true, status: true } } } })
      : null;
    const own = staff?.branch?.status === 'ACTIVE' ? staff.branch : null;
    // A receptionist with a branch checks members in only there.
    if (c.role === 'RECEPTIONIST' && own && deskBranchId && deskBranchId !== own.id) {
      throw new ForbiddenException({ code: 'WRONG_BRANCH', message: `You check members in at ${own.name} only` });
    }
    if (deskBranchId) return deskBranchId;
    if (own) return own.id;
    if (memberBranchId) return memberBranchId;
    const active = await this.prisma.db.branch.findMany({ where: { status: 'ACTIVE' }, select: { id: true }, take: 2 });
    return active.length === 1 ? active[0].id : null;
  }

  /** Open or closed now. Branch unknown: the gym counts as closed only when every active branch is. */
  private async opening(branchId: string | null, graceMinutes: number): Promise<OpeningState> {
    if (branchId) return this.openingAt(branchId, graceMinutes);
    const branches = await this.prisma.db.branch.findMany({ where: { status: 'ACTIVE' }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    if (!branches.length) return { state: 'OPEN', message: null };
    const states = await Promise.all(branches.map(async (b) => ({ name: b.name, ...(await this.openingAt(b.id, graceMinutes)) })));
    if (states.some((st) => st.state === 'OPEN')) return { state: 'OPEN', message: null };
    return {
      state: states.every((st) => st.state === 'CLOSED') ? 'CLOSED' : 'OUTSIDE_HOURS',
      message: `All branches closed — ${states.map((st) => `${st.name}: ${(st.message ?? 'closed').replace(/^Closed now — /, '')}`).join(' · ')}`,
    };
  }

  /** The door's answer for a member at a branch (default: their home branch). */
  private async evaluate(memberId: string, branchId?: string | null) {
    const tenant = currentTenant();
    const today = gymToday();
    const member = await this.loadMember(memberId);
    const balance = (await memberBalances(this.prisma.db, tenant.id, [member.id])).get(member.id) ?? 0;
    const policies = await this.policies();
    const where = await this.resolveBranch(branchId ?? undefined, member.branchId);
    const opening = await this.opening(where, policies.graceMinutes);
    const door = this.door(member.subscriptions, balance, today, tenant.expiringSoonDays, policies, opening);
    const summary = summarize(member.subscriptions, today, tenant.expiringSoonDays);
    const sub = door.subscription;
    return {
      member,
      door,
      branchId: where,
      view: {
        member: {
          id: member.id,
          memberNumber: member.memberNumber,
          fullName: member.fullName,
          phone: member.phone,
          photoUrl: member.photoPath ? `/api/files/${member.photoPath}` : null,
          archivedAt: member.archivedAt,
        },
        /** Where the check-in counts (null = branch unknown: whole gym). */
        branch: where ? await this.prisma.db.branch.findUnique({ where: { id: where }, select: { id: true, name: true } }) : null,
        /** Open or closed right now where the check-in counts. */
        opening,
        issues: door.issues,
        actions: { renew: door.renew, recordPayment: door.recordPayment },
        status: door.status,
        allowed: door.allowed,
        warning: door.warning,
        blocked: door.blocked,
        /** Staff here may let them in anyway (attendance.override). */
        canOverride: door.blocked && hasPermission('attendance.override'),
        message: door.message,
        membership: {
          status: summary.status,
          validUntil: summary.validUntil,
          daysLeft: summary.daysLeft,
          currentPlan: summary.currentPlan,
          subscriptionId: sub?.id ?? null,
          planName: sub?.planName ?? null,
          visitsLeft: sub && sub.visitLimit != null ? Math.max(0, sub.visitLimit - sub.visitsUsed) : null,
        },
        balance,
        lastVisitAt: member.lastVisitAt,
      },
    };
  }

  /** What the door would say, without checking in (search result, scanner preview). */
  async status(input: { memberId?: string; qr?: string; branchId?: string }) {
    const memberId = input.memberId ?? (await this.memberIdFromQr(input.qr!));
    const branchId = input.branchId ? (await this.branches.assertBranch(input.branchId)).id : undefined;
    return (await this.evaluate(memberId, branchId)).view;
  }

  // ---------- Check-in ----------

  /**
   * Checks a member in. Always answers 200 with what the door shows:
   * - CHECKED_IN: let in (warning set when the gym's rule warns); a visit-pack visit is used.
   * - ALREADY_IN: an allowed check-in in the last 10 minutes; nothing new is recorded.
   * - REFUSED: the gym's rule blocks; the attempt is recorded. Resend with `override.reason` and
   *   attendance.override to let them in.
   */
  async checkIn(input: z.infer<typeof checkInSchema>) {
    const method = input.qr ? ('QR' as const) : input.method;
    const memberId = input.memberId ?? (await this.memberIdFromQr(input.qr!));
    const deskBranch = input.branchId ? (await this.branches.assertBranch(input.branchId)).id : undefined;
    const { member, door, view, branchId } = await this.evaluate(memberId, deskBranch);
    if (member.archivedAt) throw new AppError('MEMBER_ARCHIVED', 'This member is archived — restore them first', HttpStatus.CONFLICT);

    const recent = await this.prisma.db.attendanceRecord.findFirst({
      where: { memberId, allowed: true, voidedAt: null, checkedInAt: { gte: new Date(Date.now() - REPEAT_WINDOW_MS) } },
      orderBy: { checkedInAt: 'desc' },
    });
    if (recent) return { outcome: 'ALREADY_IN' as const, ...view, record: await this.present(recent) };

    const override = door.blocked && input.override ? input.override.reason : null;
    if (override && !hasPermission('attendance.override')) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to let members in when the gym rules block them' });
    }
    const allowed = door.allowed || !!override;

    const record = await this.prisma.db.$transaction(async (tx) => {
      let sub = allowed ? door.subscription : null;
      let visitCounted = false;
      if (sub?.pricingKind === 'VISIT_PACK' && sub.visitLimit != null) {
        // Only while visits are left (guards two scans racing for the last visit).
        const used = await tx.subscription.updateMany({ where: { id: sub.id, visitsUsed: { lt: sub.visitLimit } }, data: { visitsUsed: { increment: 1 } } });
        if (used.count) visitCounted = true;
        else sub = null;
      }
      const row = await tx.attendanceRecord.create({
        data: {
          tenantId: currentTenant().id,
          memberId,
          branchId,
          subscriptionId: sub?.id ?? null,
          method,
          allowed,
          status: door.status,
          message: door.message,
          overrideReason: override,
          visitCounted,
          recordedById: ctx().userId ?? null,
        },
      });
      if (allowed) await tx.member.update({ where: { id: memberId }, data: { lastVisitAt: row.checkedInAt } });
      await this.events.publish(currentTenant().id, ['attendance'], tx);
      if (override) {
        await this.audit.log(
          {
            action: 'attendance.override',
            entityType: 'Member',
            entityId: memberId,
            summary: `Let ${member.fullName} in despite: ${door.message}`,
            reason: override,
            after: { attendanceId: row.id, status: door.status },
          },
          tx,
        );
      }
      return row;
    });
    const fresh = allowed ? (await this.evaluate(memberId, branchId ?? undefined)).view : view;
    return {
      outcome: allowed ? ('CHECKED_IN' as const) : ('REFUSED' as const),
      ...fresh,
      // What the door said at the moment of check-in (before the visit was used).
      status: door.status,
      message: door.message,
      allowed,
      record: await this.present(record),
    };
  }

  // ---------- Door offline (staff app) ----------

  /** Everything the staff app needs to run the door without internet (see DoorList). */
  async doorList() {
    const tenant = currentTenant();
    const today = gymToday();
    const policies = await this.policies();
    const members = await this.prisma.db.member.findMany({
      where: { archivedAt: null, mergedIntoId: null },
      select: { id: true, memberNumber: true, fullName: true, photoPath: true, branchId: true, ...MEMBER_FOR_DOOR },
      orderBy: { fullName: 'asc' },
    });
    const balances = await memberBalances(this.prisma.db, tenant.id, members.map((m) => m.id));
    const codes = await this.prisma.db.memberQrCode.findMany({ where: { revokedAt: null }, select: { tokenHash: true, memberId: true } });
    const live = new Set(members.map((m) => m.id));
    return {
      generatedAt: new Date(),
      today,
      policies: { expired: policies.expired, owing: policies.owing },
      members: members.map((m) => {
        const door = this.door(m.subscriptions, balances.get(m.id) ?? 0, today, tenant.expiringSoonDays, policies, OPEN);
        return {
          id: m.id,
          memberNumber: m.memberNumber,
          fullName: m.fullName,
          photoUrl: m.photoPath ? `/api/files/${m.photoPath}` : null,
          branchId: m.branchId,
          status: door.status,
          allowed: door.allowed,
          warning: door.warning,
          blocked: door.blocked,
          message: door.message,
          validUntil: summarize(m.subscriptions, today, tenant.expiringSoonDays).validUntil,
        };
      }),
      printedCards: codes.filter((c) => live.has(c.memberId)).map((c) => ({ codeHash: c.tokenHash, memberId: c.memberId })),
    };
  }

  /**
   * Uploads the scans the staff app queued while offline. Each is recorded at the time it was
   * scanned, with the code checked for that time; the staff member's decision (letIn) stands.
   * Safe to resend: a scan id is recorded once.
   */
  async syncOffline(input: z.infer<typeof offlineSyncSchema>) {
    const results: OfflineScanResult[] = [];
    for (const scan of input.scans) results.push(await this.syncScan(scan));
    const recorded = results.filter((r) => r.result === 'RECORDED').length;
    const problems = results.filter((r, i) => input.scans[i].letIn && !['RECORDED', 'ALREADY_SYNCED', 'DUPLICATE_VISIT'].includes(r.result)).length;
    if (recorded || problems) {
      await this.audit.log({
        action: 'attendance.offline_synced',
        entityType: 'Tenant',
        entityId: currentTenant().id,
        summary: `Uploaded ${recorded} offline check-in${recorded === 1 ? '' : 's'}${problems ? ` (${problems} let in without a valid code or member)` : ''}`,
        after: { recorded, problems, invalid: results.filter((r) => r.result !== 'RECORDED' && r.result !== 'ALREADY_SYNCED').map((r) => ({ id: r.id, result: r.result })) },
      });
    }
    if (recorded) await this.events.publish(currentTenant().id, ['attendance']);
    return { recorded, problems, results };
  }

  private async syncScan(scan: z.infer<typeof offlineScanSchema>): Promise<OfflineScanResult> {
    const out = (result: OfflineScanResult['result'], message: string, extra: Partial<OfflineScanResult> = {}): OfflineScanResult => ({
      id: scan.id,
      result,
      message,
      attendanceId: null,
      member: null,
      ...extra,
    });
    const ref = (m: { id: string; fullName: string; memberNumber: string }) => ({ id: m.id, fullName: m.fullName, memberNumber: m.memberNumber });
    const seen = await this.prisma.db.attendanceRecord.findFirst({ where: { offlineId: scan.id }, include: { member: { select: { id: true, fullName: true, memberNumber: true } } } });
    if (seen) return out('ALREADY_SYNCED', 'Already uploaded', { attendanceId: seen.id, member: ref(seen.member) });
    const at = new Date(scan.scannedAt);
    if (at.getTime() > Date.now() + 5 * 60_000) return out('TOO_OLD', 'The scan time is in the future — check the phone’s clock');
    if (at.getTime() < Date.now() - OFFLINE_MAX_HOURS * 3_600_000) return out('TOO_OLD', `Offline scans are taken up to ${OFFLINE_MAX_HOURS} hours later — add it as a past visit`);
    let memberId = scan.memberId;
    if (!memberId) {
      try {
        memberId = await this.memberIdFromQr(scan.qr!, at);
      } catch (e) {
        if (e instanceof AppError) return out('INVALID_CODE', e.message);
        throw e;
      }
    }
    const member = await this.prisma.db.member.findUnique({ where: { id: memberId }, include: MEMBER_FOR_DOOR });
    if (!member || member.mergedIntoId) return out('NOT_FOUND', 'No such member in this gym');
    if (member.archivedAt) return out('ARCHIVED', 'This member is archived', { member: ref(member) });
    const twin = await this.prisma.db.attendanceRecord.findFirst({
      where: { memberId, allowed: true, voidedAt: null, checkedInAt: { gte: new Date(at.getTime() - REPEAT_WINDOW_MS), lte: new Date(at.getTime() + REPEAT_WINDOW_MS) } },
    });
    if (twin && scan.letIn) return out('DUPLICATE_VISIT', 'A visit is already recorded around that time', { attendanceId: twin.id, member: ref(member) });
    if (scan.branchId) await this.branches.assertBranch(scan.branchId);
    const branchId = await this.resolveBranch(scan.branchId, member.branchId);
    const tenant = currentTenant();
    const day = dateInTimezone(at, tenant.timezone);
    const balance = (await memberBalances(this.prisma.db, tenant.id, [member.id])).get(member.id) ?? 0;
    const door = this.door(member.subscriptions, balance, day, tenant.expiringSoonDays, await this.policies(), OPEN);
    const allowed = scan.letIn;
    try {
      const row = await this.prisma.db.$transaction(async (tx) => {
        let sub = allowed ? door.subscription : null;
        let visitCounted = false;
        if (sub?.pricingKind === 'VISIT_PACK' && sub.visitLimit != null) {
          const used = await tx.subscription.updateMany({ where: { id: sub.id, visitsUsed: { lt: sub.visitLimit } }, data: { visitsUsed: { increment: 1 } } });
          if (used.count) visitCounted = true;
          else sub = null;
        }
        const r = await tx.attendanceRecord.create({
          data: {
            tenantId: tenant.id,
            memberId: member.id,
            branchId,
            subscriptionId: sub?.id ?? null,
            checkedInAt: at,
            method: scan.qr ? 'QR' : 'MANUAL',
            allowed,
            status: door.status,
            message: `${door.message} (door offline)`,
            overrideReason: allowed && door.blocked ? 'Let in while the door was offline' : null,
            visitCounted,
            recordedById: ctx().userId ?? null,
            offlineId: scan.id,
            syncedAt: new Date(),
          },
        });
        if (allowed && (!member.lastVisitAt || member.lastVisitAt < at)) await tx.member.update({ where: { id: member.id }, data: { lastVisitAt: at } });
        return r;
      });
      return out('RECORDED', allowed ? door.message : 'Turned away (recorded)', { attendanceId: row.id, member: ref(member) });
    } catch (e) {
      // The same scan uploaded twice at once.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return out('ALREADY_SYNCED', 'Already uploaded', { member: ref(member) });
      throw e;
    }
  }

  /** Undo a check-in made by mistake: it stops counting and a visit-pack visit is given back. */
  /**
   * Records a visit that happened earlier but was not checked in (paper list, forgot to scan).
   * Counted against a visit pack like a normal visit; refused if one is already recorded then.
   */
  async addPastVisit(input: z.infer<typeof addPastVisitSchema>) {
    const at = new Date(input.checkedInAt);
    if (at.getTime() > Date.now() + 60_000) throw new AppError('VALIDATION_FAILED', 'That time is in the future — use check-in', 400, { fieldErrors: { checkedInAt: 'In the future' } });
    if (at.getTime() < Date.now() - PAST_VISIT_MAX_DAYS * 86_400_000) {
      throw new AppError('VALIDATION_FAILED', `Visits can be added up to ${PAST_VISIT_MAX_DAYS} days back`, 400, { fieldErrors: { checkedInAt: 'Too long ago' } });
    }
    const member = await this.prisma.db.member.findUnique({ where: { id: input.memberId }, select: { id: true, fullName: true, branchId: true, archivedAt: true, mergedIntoId: true, lastVisitAt: true } });
    if (!member) throw notFound('Member');
    if (member.mergedIntoId) throw new AppError('MEMBER_MERGED', 'This member was merged into another one', HttpStatus.CONFLICT);
    if (member.archivedAt) throw new AppError('MEMBER_ARCHIVED', 'This member is archived — restore them first', HttpStatus.CONFLICT);
    const twin = await this.prisma.db.attendanceRecord.findFirst({
      where: { memberId: member.id, allowed: true, voidedAt: null, checkedInAt: { gte: new Date(at.getTime() - REPEAT_WINDOW_MS), lte: new Date(at.getTime() + REPEAT_WINDOW_MS) } },
    });
    if (twin) throw new AppError('DUPLICATE_VISIT', 'A visit is already recorded around that time', HttpStatus.CONFLICT, { attendanceId: twin.id });
    if (input.branchId) await this.branches.assertBranch(input.branchId);
    const branchId = await this.resolveBranch(input.branchId, member.branchId);
    const day = toDbDate(dateInTimezone(at, currentTenant().timezone));
    const sub = await this.prisma.db.subscription.findFirst({
      where: { memberId: member.id, status: { not: 'CANCELLED' }, startDate: { lte: day }, endDate: { gte: day } },
      orderBy: [{ pricingKind: 'asc' }, { endDate: 'desc' }],
    });
    const row = await this.prisma.db.$transaction(async (tx) => {
      let visitCounted = false;
      if (sub?.pricingKind === 'VISIT_PACK' && sub.visitLimit != null) {
        const used = await tx.subscription.updateMany({ where: { id: sub.id, visitsUsed: { lt: sub.visitLimit } }, data: { visitsUsed: { increment: 1 } } });
        visitCounted = used.count > 0;
      }
      const r = await tx.attendanceRecord.create({
        data: {
          tenantId: currentTenant().id,
          memberId: member.id,
          branchId,
          subscriptionId: sub?.id ?? null,
          checkedInAt: at,
          method: 'MANUAL',
          allowed: true,
          status: sub ? 'ACTIVE' : 'NO_MEMBERSHIP',
          message: `Added later: ${input.reason}`,
          overrideReason: input.reason,
          visitCounted,
          recordedById: ctx().userId ?? null,
        },
      });
      if (!member.lastVisitAt || member.lastVisitAt < at) await tx.member.update({ where: { id: member.id }, data: { lastVisitAt: at } });
      await this.audit.log(
        { action: 'attendance.added', entityType: 'Member', entityId: member.id, summary: `Added a visit for ${member.fullName} on ${dateInTimezone(at, currentTenant().timezone)} (recorded later)`, reason: input.reason, after: { attendanceId: r.id, checkedInAt: at } },
        tx,
      );
      return r;
    });
    return this.present(row);
  }

  async void(id: string, reason: string) {
    const rec = await this.prisma.db.attendanceRecord.findUnique({ where: { id }, include: { member: { select: { fullName: true } } } });
    if (!rec) throw notFound('Check-in');
    if (rec.voidedAt) throw new AppError('ALREADY_VOIDED', 'This check-in was already undone', HttpStatus.CONFLICT);
    const done = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.attendanceRecord.update({ where: { id }, data: { voidedAt: new Date(), voidedById: ctx().userId ?? null, voidReason: reason } });
      if (rec.visitCounted && rec.subscriptionId) {
        await tx.subscription.updateMany({ where: { id: rec.subscriptionId, visitsUsed: { gt: 0 } }, data: { visitsUsed: { decrement: 1 } } });
      }
      const last = await tx.attendanceRecord.findFirst({ where: { memberId: rec.memberId, allowed: true, voidedAt: null }, orderBy: { checkedInAt: 'desc' } });
      await tx.member.update({ where: { id: rec.memberId }, data: { lastVisitAt: last?.checkedInAt ?? null } });
      await this.audit.log(
        {
          action: 'attendance.voided',
          entityType: 'Member',
          entityId: rec.memberId,
          summary: `Undid check-in of ${rec.member.fullName}${rec.visitCounted ? ' (visit given back)' : ''}`,
          reason,
          before: { attendanceId: id, checkedInAt: rec.checkedInAt },
        },
        tx,
      );
      return row;
    });
    return this.present(done);
  }

  async checkOut(id: string) {
    const rec = await this.prisma.db.attendanceRecord.findUnique({ where: { id } });
    if (!rec) throw notFound('Check-in');
    if (!rec.allowed || rec.voidedAt) throw new AppError('NOT_CHECKED_IN', 'This member was not checked in', HttpStatus.CONFLICT);
    if (rec.checkedOutAt) return this.present(rec);
    const out = await this.prisma.db.attendanceRecord.update({ where: { id }, data: { checkedOutAt: new Date() } });
    await this.events.publish(currentTenant().id, ['attendance']);
    return this.present(out);
  }

  // ---------- Reading ----------

  private async present(r: AttendanceRecord, names?: Map<string, string>, members?: Map<string, { id: string; fullName: string; memberNumber: string }>) {
    const staff = names ?? (await this.staffNames([r.recordedById, r.voidedById]));
    const member =
      members?.get(r.memberId) ??
      (await this.prisma.db.member.findUniqueOrThrow({ where: { id: r.memberId }, select: { id: true, fullName: true, memberNumber: true } }));
    return {
      id: r.id,
      member,
      branchId: r.branchId,
      subscriptionId: r.subscriptionId,
      checkedInAt: r.checkedInAt,
      checkedOutAt: r.checkedOutAt,
      method: r.method,
      allowed: r.allowed,
      status: r.status as DoorStatus,
      message: r.message,
      overrideReason: r.overrideReason,
      visitCounted: r.visitCounted,
      recordedBy: r.recordedById ? (staff.get(r.recordedById) ?? null) : null,
      voidedAt: r.voidedAt,
      voidedBy: r.voidedById ? (staff.get(r.voidedById) ?? null) : null,
      voidReason: r.voidReason,
    };
  }

  private async staffNames(ids: (string | null)[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = unique.length ? await this.prisma.system.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } }) : [];
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  /** Check-ins in a period (default today), newest first. Refused and undone ones are included unless filtered. */
  async list(q: z.infer<typeof attendanceListQuerySchema>) {
    const tz = currentTenant().timezone;
    const today = gymToday();
    const from = q.from ?? today;
    const to = q.to ?? today;
    if (to < from) throw new AppError('VALIDATION_FAILED', '"to" must be on or after "from"', 400, { fieldErrors: { to: 'Before from' } });
    const where: Prisma.AttendanceRecordWhereInput = {
      checkedInAt: { gte: zonedDayStart(from, tz), lt: zonedDayStart(addDays(to, 1), tz) },
      ...(q.memberId ? { memberId: q.memberId } : {}),
      ...(q.branchId ? { branchId: q.branchId } : {}),
      ...(q.result === 'allowed' ? { allowed: true, voidedAt: null } : q.result === 'refused' ? { allowed: false } : q.result === 'voided' ? { voidedAt: { not: null } } : {}),
    };
    const [rows, total, visits, refused, people] = await Promise.all([
      this.prisma.db.attendanceRecord.findMany({ where, orderBy: { checkedInAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.db.attendanceRecord.count({ where }),
      this.prisma.db.attendanceRecord.count({ where: { ...where, allowed: true, voidedAt: null } }),
      this.prisma.db.attendanceRecord.count({ where: { ...where, allowed: false } }),
      this.prisma.db.attendanceRecord.groupBy({ by: ['memberId'], where: { ...where, allowed: true, voidedAt: null } }),
    ]);
    const names = await this.staffNames(rows.flatMap((r) => [r.recordedById, r.voidedById]));
    const memberRows = await this.prisma.db.member.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.memberId))] } },
      select: { id: true, fullName: true, memberNumber: true },
    });
    const members = new Map(memberRows.map((m) => [m.id, m]));
    return {
      from,
      to,
      items: await Promise.all(rows.map((r) => this.present(r, names, members))),
      total,
      page: q.page,
      pageSize: q.pageSize,
      /** Over the whole filter, not just this page. */
      totals: { visits, members: people.length, refused },
    };
  }
}
