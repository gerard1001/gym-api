import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import {
  effectivePermissions,
  type acceptInvitationSchema,
  type inviteStaffSchema,
  type Permission,
  type staffProfileSchema,
  type updateStaffSchema,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { actorLabel, ctx, currentTenant, runAsTenant } from '../common/request-context';
import { config } from '../common/config';
import { newToken, sha256 } from '../common/crypto';
import { hashPassword, verifyPassword } from '../auth/auth.service';
import { SessionService } from '../auth/session.service';
import { BranchesService } from '../branches/branches.service';
import { MailService } from '../mail/mail.service';
import { inviteCode, staffInvitation, staffJoined } from '../mail/emails';
import { maskEmail } from '../mail/mail.service';
import { gymBrand } from '../mail/brand';
import { staffLanguage, tenantLanguage } from '../mail/language';
import { randomInt, timingSafeEqual } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { SaasService } from '../saas/saas.service';

const INVITE_TTL_DAYS = 3;
/** Email code for new accounts joining from an invitation. */
const CODE_TTL_MINUTES = 15;
const CODE_RESEND_SECONDS = 60;
const CODE_MAX_SENDS = 5;
const CODE_MAX_ATTEMPTS = 5;
const codeHash = (invitationId: string, code: string) => sha256(`invite:${invitationId}:${code}`);

@Injectable()
export class StaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
    private readonly branches: BranchesService,
    private readonly mail: MailService,
    private readonly saas: SaasService,
  ) {}

  private readonly logger = new Logger('StaffInvitations');

  async list() {
    const staff = await this.prisma.db.staffMembership.findMany({
      include: {
        user: { select: { id: true, fullName: true, email: true, phone: true, lastLoginAt: true } },
        branch: { select: { id: true, name: true } },
        profile: { select: { jobTitle: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    const invitations = await this.prisma.db.invitation.findMany({
      where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    const multiBranch = (await this.prisma.db.branch.count({ where: { status: 'ACTIVE' } })) > 1;
    return {
      staff: staff.map((s) => ({
        id: s.id,
        userId: s.userId,
        fullName: s.user.fullName,
        email: s.user.email,
        phone: s.user.phone,
        lastLoginAt: s.user.lastLoginAt,
        branch: s.branch,
        jobTitle: s.profile?.jobTitle ?? null,
        role: s.role,
        status: s.status,
        grants: s.grants,
        revokes: s.revokes,
        permissions: effectivePermissions(s.role, s.grants, s.revokes),
        isYou: s.userId === ctx().userId,
        /** A receptionist without a branch in a gym with several: assign one (check-in uses it). */
        needsBranch: multiBranch && s.role === 'RECEPTIONIST' && !s.branch,
      })),
      invitations: invitations.map((i) => ({ id: i.id, email: i.email, role: i.role, branchId: i.branchId, expiresAt: i.expiresAt, createdAt: i.createdAt })),
    };
  }

  /** In a gym with several branches, a receptionist works at one: their branch is required. */
  private async branchRequired(role: string) {
    if (role !== 'RECEPTIONIST') return false;
    return (await this.prisma.db.branch.count({ where: { status: 'ACTIVE' } })) > 1;
  }

  private branchMissing() {
    return new AppError('BRANCH_REQUIRED', 'Choose the branch this receptionist works at', HttpStatus.BAD_REQUEST, { fieldErrors: { branchId: 'Required for receptionists' } });
  }

  /** A staff manager can never hand out more access than they have themselves. */
  private assertCanGrant(perms: Permission[]) {
    const c = ctx();
    if (c.role === 'OWNER') return;
    const excess = perms.filter((p) => !c.permissions.has(p));
    if (excess.length) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You cannot give permissions you do not have', missing: excess });
    }
  }

  async invite(input: z.infer<typeof inviteStaffSchema>) {
    const tenant = currentTenant();
    this.assertCanGrant(effectivePermissions(input.role));
    if (input.branchId) await this.branches.assertBranch(input.branchId);
    if (!input.branchId && (await this.branchRequired(input.role))) throw this.branchMissing();
    // Re-sending to someone already invited replaces that invite, so it adds nobody.
    const replacing = await this.prisma.db.invitation.count({ where: { email: input.email, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } });
    if (!replacing) await this.saas.assertCanAdd('staff');
    const user = await this.prisma.system.user.findUnique({ where: { email: input.email } });
    if (user) {
      const existing = await this.prisma.db.staffMembership.findFirst({ where: { userId: user.id } });
      if (existing) throw new AppError('ALREADY_STAFF', 'This person is already on your staff', HttpStatus.CONFLICT);
    }
    const token = newToken();
    const invitation = await this.prisma.db.$transaction(async (tx) => {
      // Replace older pending invites to the same address.
      await tx.invitation.updateMany({
        where: { email: input.email, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      const inv = await tx.invitation.create({
        data: {
          tenantId: tenant.id,
          email: input.email,
          role: input.role,
          branchId: input.branchId,
          tokenHash: sha256(token),
          invitedById: ctx().userId!,
          expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
        },
      });
      await this.audit.log(
        { action: 'staff.invited', entityType: 'Invitation', entityId: inv.id, summary: `Invited ${input.email} as ${input.role}` },
        tx,
      );
      return inv;
    });
    const inviteUrl = `${config.webOrigin}/invite/${token}`;
    const branch = input.branchId ? await this.prisma.db.branch.findUnique({ where: { id: input.branchId }, select: { name: true } }) : null;
    const mail = await this.mail.send({
      to: { email: invitation.email },
      category: 'staff-invitation',
      ...staffInvitation({ language: await this.inviteeLanguage(user, tenant.id), brand: await gymBrand(this.prisma.system, tenant.id), gymName: tenant.name, inviterName: actorLabel(), role: invitation.role, branchName: branch?.name ?? null, url: inviteUrl, expiresAt: invitation.expiresAt, hasAccount: !!user }),
    });
    return {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      branchId: invitation.branchId,
      expiresAt: invitation.expiresAt,
      /** Also shown to the inviter, to share another way (WhatsApp, SMS) if the email does not arrive. */
      inviteUrl,
      /** The invitation email went out (false: no mail provider, or the provider refused it). */
      emailSent: mail.sent,
    };
  }

  async revokeInvitation(id: string) {
    const inv = await this.prisma.db.invitation.findUnique({ where: { id } });
    if (!inv) throw notFound('Invitation');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.invitation.update({ where: { id }, data: { revokedAt: new Date() } });
      await this.audit.log({ action: 'staff.invitation_revoked', entityType: 'Invitation', entityId: id, summary: `Cancelled invitation for ${inv.email}` }, tx);
    });
  }

  async update(id: string, input: z.infer<typeof updateStaffSchema>) {
    const c = ctx();
    const staff = await this.prisma.db.staffMembership.findUnique({ where: { id }, include: { user: true } });
    if (!staff) throw notFound('Staff member');
    if (staff.role === 'OWNER') throw new ForbiddenException('The gym owner cannot be changed');
    if (staff.userId === c.userId) throw new ForbiddenException('You cannot change your own access');

    const role = input.role ?? staff.role;
    const grants = input.grants ?? staff.grants;
    const revokes = input.revokes ?? staff.revokes;
    const next = effectivePermissions(role, grants, revokes);
    this.assertCanGrant(next);
    if (input.branchId) await this.branches.assertBranch(input.branchId);
    const branchId = input.branchId !== undefined ? input.branchId : staff.branchId;
    // Checked when the role or branch is being set (other edits don't force it on older records).
    if ((input.role !== undefined || input.branchId !== undefined) && !branchId && (await this.branchRequired(role))) throw this.branchMissing();

    const updated = await this.prisma.db.$transaction(async (tx) => {
      const u = await tx.staffMembership.update({ where: { id }, data: { role, grants, revokes, branchId, status: input.status ?? staff.status } });
      await this.audit.log(
        {
          action: 'staff.access_changed',
          entityType: 'StaffMembership',
          entityId: id,
          summary: `Changed access for ${staff.user.fullName}`,
          before: { role: staff.role, status: staff.status, branchId: staff.branchId, permissions: effectivePermissions(staff.role, staff.grants, staff.revokes) },
          after: { role: u.role, status: u.status, branchId: u.branchId, permissions: next },
        },
        tx,
      );
      return u;
    });
    if (updated.status === 'DISABLED') await this.sessions.revokeForUserInTenant(staff.userId, staff.tenantId);
    return { id: updated.id, role: updated.role, status: updated.status, branchId: updated.branchId, permissions: next };
  }

  // ---------- Staff profiles (HR details) ----------

  private async loadStaff(id: string) {
    const staff = await this.prisma.db.staffMembership.findUnique({ where: { id }, include: { user: { select: { fullName: true } }, profile: true } });
    if (!staff) throw notFound('Staff member');
    return staff;
  }

  private presentProfile(staffMembershipId: string, p: Awaited<ReturnType<StaffService['loadStaff']>>['profile']) {
    return {
      staffMembershipId,
      jobTitle: p?.jobTitle ?? null,
      employeeNumber: p?.employeeNumber ?? null,
      startDate: fromDbDate(p?.startDate),
      endDate: fromDbDate(p?.endDate),
      emergencyContactName: p?.emergencyContactName ?? null,
      emergencyContactPhone: p?.emergencyContactPhone ?? null,
      notes: p?.notes ?? null,
      updatedAt: p?.updatedAt ?? null,
    };
  }

  async getProfile(id: string) {
    const staff = await this.loadStaff(id);
    return this.presentProfile(id, staff.profile);
  }

  /** Creates or replaces the profile (PUT semantics: omitted fields are cleared). */
  async putProfile(id: string, input: z.infer<typeof staffProfileSchema>) {
    const staff = await this.loadStaff(id);
    const data = {
      ...input,
      startDate: input.startDate ? toDbDate(input.startDate) : null,
      endDate: input.endDate ? toDbDate(input.endDate) : null,
    };
    const before = this.presentProfile(id, staff.profile);
    return this.prisma.db.$transaction(async (tx) => {
      const tenantId = currentTenant().id;
      const p = await tx.staffProfile.upsert({
        where: { tenantId_staffMembershipId: { tenantId, staffMembershipId: id } },
        create: { ...data, tenantId, staffMembershipId: id },
        update: data,
      });
      const after = this.presentProfile(id, p);
      await this.audit.log(
        { action: 'staff.profile_updated', entityType: 'StaffProfile', entityId: p.id, summary: `Updated staff profile for ${staff.user.fullName}`, before, after },
        tx,
      );
      return after;
    });
  }

  // ---------- Public invitation flow ----------

  private async findValidInvitation(token: string) {
    const inv = await this.prisma.system.invitation.findUnique({ where: { tokenHash: sha256(token) }, include: { tenant: true } });
    if (!inv || inv.revokedAt || inv.acceptedAt || inv.expiresAt < new Date()) {
      throw new AppError('INVITE_INVALID', 'This invitation link is invalid or has expired. Ask the gym for a new one.', HttpStatus.NOT_FOUND);
    }
    if (inv.tenant.status !== 'ACTIVE') throw new AppError('GYM_UNAVAILABLE', 'This gym is not active', HttpStatus.FORBIDDEN);
    return inv;
  }

  async describeInvitation(token: string) {
    const inv = await this.findValidInvitation(token);
    const user = await this.prisma.system.user.findUnique({ where: { email: inv.email } });
    // A new account must enter a code sent to the invited email (POST /invitations/:token/send-code).
    return { gymName: inv.tenant.name, email: inv.email, role: inv.role, hasAccount: !!user, needsCode: !user };
  }

  /**
   * Emails a 6-digit code to the invited address, so a new account proves it owns that email:
   * a forwarded or leaked link alone is not enough to join. Once a minute, 5 per invitation.
   */
  async sendInvitationCode(token: string) {
    const inv = await this.findValidInvitation(token);
    if (await this.prisma.system.user.findUnique({ where: { email: inv.email }, select: { id: true } })) {
      throw new AppError('NO_CODE_NEEDED', 'You already have an account — enter its password to join', HttpStatus.CONFLICT);
    }
    if (inv.codeSends >= CODE_MAX_SENDS) {
      throw new AppError('TOO_MANY_CODES', 'Too many codes were sent — ask the gym for a new invitation', HttpStatus.TOO_MANY_REQUESTS);
    }
    const wait = inv.codeSentAt ? Math.ceil(CODE_RESEND_SECONDS - (Date.now() - inv.codeSentAt.getTime()) / 1000) : 0;
    if (wait > 0) throw new AppError('CODE_RECENTLY_SENT', `A code was just sent — you can ask for another in ${wait} s`, HttpStatus.TOO_MANY_REQUESTS, { retryAfterSeconds: wait });
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60_000);
    // Conditional, so two clicks at once cannot both send.
    const { count } = await this.prisma.system.invitation.updateMany({
      where: { id: inv.id, codeSends: inv.codeSends },
      data: { codeHash: codeHash(inv.id, code), codeExpiresAt: expiresAt, codeSentAt: new Date(), codeSends: { increment: 1 }, codeAttempts: 0 },
    });
    if (!count) throw new AppError('CODE_RECENTLY_SENT', 'A code was just sent — check your email', HttpStatus.TOO_MANY_REQUESTS, { retryAfterSeconds: CODE_RESEND_SECONDS });
    if (process.env.NODE_ENV !== 'production') this.logger.log(`[dev only] invitation code for ${inv.email}: ${code}`);
    const invitee = await this.prisma.system.user.findUnique({ where: { email: inv.email }, select: { id: true, language: true } });
    const language = await this.inviteeLanguage(invitee, inv.tenantId);
    const sent = await this.mail.send({ to: { email: inv.email }, category: 'invite-code', ...inviteCode(inv.tenant.name, code, CODE_TTL_MINUTES, language) });
    if (!sent.sent && this.mail.enabled) {
      // Let them try again straight away.
      await this.prisma.system.invitation.update({ where: { id: inv.id }, data: { codeSentAt: null, codeSends: { decrement: 1 } } });
      throw new AppError('EMAIL_FAILED', 'We could not send the code — try again in a moment', HttpStatus.SERVICE_UNAVAILABLE);
    }
    return { sentTo: maskEmail(inv.email), expiresAt, resendAfterSeconds: CODE_RESEND_SECONDS };
  }

  /** Checks the code for a new account; a wrong one counts, 5 wrong and a new code is needed. */
  private async checkCode(inv: { id: string; codeHash: string | null; codeExpiresAt: Date | null; codeAttempts: number }, code: string | undefined) {
    if (!code) throw new AppError('CODE_REQUIRED', 'Enter the code we emailed you', HttpStatus.BAD_REQUEST, { fieldErrors: { code: 'Enter the 6-digit code' } });
    if (!inv.codeHash || !inv.codeExpiresAt || inv.codeExpiresAt < new Date() || inv.codeAttempts >= CODE_MAX_ATTEMPTS) {
      throw new AppError('CODE_EXPIRED', 'This code has expired — send a new one', HttpStatus.BAD_REQUEST, { fieldErrors: { code: 'Expired — send a new code' } });
    }
    const a = Buffer.from(codeHash(inv.id, code));
    const b = Buffer.from(inv.codeHash);
    if (a.length === b.length && timingSafeEqual(a, b)) return;
    const u = await this.prisma.system.invitation.update({ where: { id: inv.id }, data: { codeAttempts: { increment: 1 } }, select: { codeAttempts: true } });
    const left = Math.max(0, CODE_MAX_ATTEMPTS - u.codeAttempts);
    throw new AppError('CODE_WRONG', left ? `That code is not right — ${left} ${left === 1 ? 'try' : 'tries'} left` : 'Too many wrong codes — send a new one', HttpStatus.BAD_REQUEST, {
      fieldErrors: { code: left ? 'Wrong code' : 'Send a new code' },
      attemptsLeft: left,
    });
  }

  /** An invitee with an account gets their own language; someone new gets the gym's. */
  private inviteeLanguage(user: { id: string; language: string | null } | null, tenantId: string) {
    return user ? staffLanguage(this.prisma.system, user, tenantId) : tenantLanguage(this.prisma.system, tenantId);
  }

  /** Tell the owners and the inviter that someone joined (never fails the join). */
  private async notifyJoined(inv: { tenantId: string; invitedById: string; role: string; branchId: string | null; tenant: { name: string } }, joined: { id: string; fullName: string; email: string }) {
    try {
      const [owners, inviter, branch] = await Promise.all([
        this.prisma.system.staffMembership.findMany({ where: { tenantId: inv.tenantId, role: 'OWNER', status: 'ACTIVE' }, include: { user: { select: { id: true, email: true, fullName: true, language: true } } } }),
        this.prisma.system.user.findUnique({ where: { id: inv.invitedById }, select: { id: true, email: true, fullName: true, language: true } }),
        inv.branchId ? this.prisma.system.branch.findUnique({ where: { id: inv.branchId }, select: { name: true } }) : null,
      ]);
      const to = new Map<string, { id: string; email: string; fullName: string; language: string | null }>();
      for (const u of [...owners.map((o) => o.user), ...(inviter ? [inviter] : [])]) if (u.id !== joined.id) to.set(u.id, u);
      for (const u of to.values()) {
        await this.mail.send({
          to: { email: u.email, name: u.fullName },
          category: 'staff-joined',
          ...staffJoined({ language: await staffLanguage(this.prisma.system, u, inv.tenantId), recipientName: u.fullName, gymName: inv.tenant.name, name: joined.fullName, email: joined.email, role: inv.role, branchName: branch?.name ?? null, staffUrl: `${config.webOrigin}/staff` }),
        });
      }
    } catch (e) {
      this.logger.warn(`Could not send "joined" emails: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async acceptInvitation(token: string, input: z.infer<typeof acceptInvitationSchema>) {
    const inv = await this.findValidInvitation(token);
    const existing = await this.prisma.system.user.findUnique({ where: { email: inv.email } });
    // Existing users join with their password only; a new account also needs a name.
    const { fullName, password } = input;
    const needsName = !existing && !fullName;
    if (!password || needsName) {
      throw new AppError('VALIDATION_FAILED', 'Please correct the highlighted fields', 400, {
        fieldErrors: { ...(needsName ? { fullName: 'Your name is required' } : {}), ...(!password ? { password: 'Password is required' } : {}) },
      });
    }
    if (existing && !(await verifyPassword(password, existing.passwordHash))) {
      throw new AppError('INVALID_CREDENTIALS', 'You already have an account — enter its password to join this gym', HttpStatus.UNAUTHORIZED, {
        fieldErrors: { password: 'Incorrect password for your existing account' },
      });
    }
    // A new account must prove it owns the invited email.
    if (!existing) await this.checkCode(inv, input.code);
    const passwordHash = existing ? null : await hashPassword(password);
    const tenant = inv.tenant;
    const result = await runAsTenant(
      { id: tenant.id, name: tenant.name, currency: tenant.currency, timezone: tenant.timezone, renewalMode: tenant.renewalMode, expiringSoonDays: tenant.expiringSoonDays },
      () =>
        this.prisma.db.$transaction(async (tx) => {
          const user =
            existing ?? (await tx.user.create({ data: { email: inv.email, fullName: fullName!, passwordHash: passwordHash!, emailVerifiedAt: new Date() } }));
          const already = await tx.staffMembership.findFirst({ where: { userId: user.id } });
          if (already) throw new AppError('ALREADY_STAFF', 'You are already on this gym’s staff', HttpStatus.CONFLICT);
          await tx.staffMembership.create({ data: { tenantId: tenant.id, userId: user.id, role: inv.role, branchId: inv.branchId } });
          // Conditional: the same link used twice at once joins only once.
          const used = await tx.invitation.updateMany({ where: { id: inv.id, acceptedAt: null, revokedAt: null }, data: { acceptedAt: new Date(), codeHash: null } });
          if (!used.count) throw new AppError('INVITE_INVALID', 'This invitation was already used', HttpStatus.CONFLICT);
          const store = ctx();
          store.userId = user.id;
          store.userName = user.fullName;
          await this.audit.log({ action: 'staff.joined', entityType: 'User', entityId: user.id, summary: `${user.fullName} joined as ${inv.role}` }, tx);
          return { userId: user.id, tenantId: tenant.id, user: { id: user.id, fullName: user.fullName, email: user.email } };
        }),
      { ip: ctx().ip },
    );
    void this.notifyJoined(inv, result.user);
    return { userId: result.userId, tenantId: result.tenantId };
  }
}
