import { ForbiddenException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import type { z } from 'zod';
import {
  effectivePermissions,
  type changePasswordSchema,
  type loginSchema,
  type registerGymSchema,
  type Language,
  type updateProfileSchema,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppError } from '../common/errors';
import { ctx } from '../common/request-context';
import { AuditService, diff } from '../audit/audit.service';
import { MailService } from '../mail/mail.service';
import { passwordChanged } from '../mail/emails';
import { staffLanguage } from '../mail/language';
import { AuthTokensService } from './auth-tokens.service';
import { SessionService } from './session.service';
import { SaasService } from '../saas/saas.service';
import { SupportService } from './support.service';

const BCRYPT_ROUNDS = 12;
// Used to keep response time similar whether or not the email exists.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

export const hashPassword = (p: string) => bcrypt.hash(p, BCRYPT_ROUNDS);
export const verifyPassword = (p: string, hash: string) => bcrypt.compare(p, hash);

function slugify(name: string) {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'gym'}-${randomBytes(3).toString('hex')}`;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly tokens: AuthTokensService,
    private readonly sessions: SessionService,
    private readonly mail: MailService,
    private readonly saas: SaasService,
    private readonly support: SupportService,
  ) {}

  /** Create a gym and its owner. An existing user (correct password) can register another gym. */
  async registerGym(input: z.infer<typeof registerGymSchema>) {
    const existing = await this.prisma.system.user.findUnique({ where: { email: input.ownerEmail } });
    if (existing && !(await verifyPassword(input.password, existing.passwordHash))) {
      throw new AppError(
        'EMAIL_TAKEN',
        'An account with this email already exists. Sign in, or use the same password to add another gym to it.',
        HttpStatus.CONFLICT,
      );
    }
    const passwordHash = existing ? null : await hashPassword(input.password);

    const result = await this.prisma.system.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          name: input.gymName,
          slug: slugify(input.gymName),
          address: input.address,
          phone: input.gymPhone,
          email: input.gymEmail,
          currency: input.currency,
          timezone: input.timezone,
          ...(input.language ? { defaultLanguage: input.language } : {}),
        },
      });
      const user =
        existing ??
        (await tx.user.create({
          data: { email: input.ownerEmail, fullName: input.ownerName, passwordHash: passwordHash!, language: input.language ?? null },
        }));
      // Every gym starts with one branch; hours, staff and (later) members hang off it.
      const branch = await tx.branch.create({
        data: { tenantId: tenant.id, name: 'Main', address: input.address, phone: input.gymPhone },
      });
      await tx.staffMembership.create({ data: { tenantId: tenant.id, userId: user.id, role: 'OWNER', branchId: branch.id } });
      // Free trial of GymPin.
      await this.saas.startTrial(tx, tenant.id, tenant.timezone);
      const store = ctx();
      store.userId = user.id;
      store.userName = user.fullName;
      await this.audit.log(
        { tenantId: tenant.id, action: 'tenant.registered', entityType: 'Tenant', entityId: tenant.id, summary: `Gym "${tenant.name}" registered` },
        tx,
      );
      return { user, tenant };
    });
    // Welcome + confirm the address (not awaited: sign-up stays fast; sending never throws).
    if (!result.user.emailVerifiedAt) void this.tokens.issue('EMAIL_VERIFY', result.user, { isNewGym: true, tenantId: result.tenant.id }).catch(() => undefined);
    return result;
  }

  async validateLogin(input: z.infer<typeof loginSchema>) {
    const user = await this.prisma.system.user.findUnique({ where: { email: input.email } });
    const ok = await verifyPassword(input.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) {
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Incorrect email or password' });
    }
    if (user.status === 'SUSPENDED') {
      throw new ForbiddenException({ code: 'ACCOUNT_SUSPENDED', message: 'Your account is suspended. Contact support.' });
    }
    const memberships = await this.prisma.system.staffMembership.findMany({
      where: { userId: user.id, status: 'ACTIVE' },
      include: { tenant: true },
      orderBy: { createdAt: 'asc' },
    });
    const usable = memberships.filter((m) => m.tenant.status === 'ACTIVE');
    let tenantId: string | null = null;
    if (input.tenantId) {
      if (!usable.some((m) => m.tenantId === input.tenantId)) throw new ForbiddenException('You do not have access to that gym');
      tenantId = input.tenantId;
    } else {
      tenantId = usable.length ? usable[0].tenantId : null;
    }
    if (!tenantId && !user.isPlatformAdmin) {
      const suspended = memberships.find((m) => m.tenant.status !== 'ACTIVE');
      throw new ForbiddenException({
        code: 'NO_ACTIVE_GYM',
        message: suspended
          ? `${suspended.tenant.name} is currently ${suspended.tenant.status.toLowerCase()}. Contact support.`
          : 'Your account does not have access to any gym.',
      });
    }
    return { user, tenantId };
  }

  async me() {
    const c = ctx();
    const user = await this.prisma.system.user.findUniqueOrThrow({ where: { id: c.userId! } });
    const memberships = await this.prisma.system.staffMembership.findMany({
      where: { userId: user.id, status: 'ACTIVE', tenant: { status: 'ACTIVE' } },
      include: { tenant: { select: { id: true, name: true, logoPath: true } } },
      orderBy: { createdAt: 'asc' },
    });
    // Gyms they work at that GymPin stopped or archived (not deleted): say why instead of "no gyms".
    const unavailable = await this.prisma.system.staffMembership.findMany({
      where: { userId: user.id, status: 'ACTIVE', tenant: { status: { not: 'ACTIVE' }, deletedAt: null } },
      select: { tenant: { select: { id: true, name: true, status: true, statusReason: true, statusChangedAt: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const tenant = c.tenant
      ? await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: c.tenant.id } })
      : null;
    const gymPlan = c.tenant ? await this.saas.summary(c.tenant.id, c.tenant.timezone) : null;
    const staffBranch = c.staffMembershipId
      ? ((await this.prisma.db.staffMembership.findUnique({ where: { id: c.staffMembershipId }, select: { branch: { select: { id: true, name: true, status: true } } } }))?.branch ?? null)
      : null;
    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        status: user.status,
        emailVerifiedAt: user.emailVerifiedAt,
        phoneVerifiedAt: user.phoneVerifiedAt,
        isPlatformAdmin: user.isPlatformAdmin,
        language: user.language as Language | null,
      },
      tenant: tenant && {
        id: tenant.id,
        name: tenant.name,
        address: tenant.address,
        phone: tenant.phone,
        email: tenant.email,
        currency: tenant.currency,
        timezone: tenant.timezone,
        renewalMode: tenant.renewalMode,
        expiringSoonDays: tenant.expiringSoonDays,
        logoUrl: tenant.logoPath ? `/api/files/${tenant.logoPath}` : null,
      },
      role: c.role ?? null,
      /** The staff member's branch in this gym; receptionists check in only here (branchLocked). */
      branch: staffBranch && staffBranch.status === 'ACTIVE' ? { id: staffBranch.id, name: staffBranch.name } : null,
      branchLocked: c.role === 'RECEPTIONIST' && staffBranch?.status === 'ACTIVE',
      permissions: c.tenant ? [...c.permissions] : [],
      /**
       * The gym's GymPin plan, for banners and upgrade prompts (null = no plan: nothing limited).
       * paused: areas paused because GymPin is not paid (changes there answer 402 GYM_RESTRICTED).
       */
      /**
       * The gym's GymPin plan for banners / upgrade prompts. null while GymPin billing is OFF:
       * show nothing about plans. freeAccess set: free (early access or founding gym).
       */
      gymPlan,
      gyms: memberships.map((m) => ({
        id: m.tenant.id,
        name: m.tenant.name,
        role: m.role,
        permissions: effectivePermissions(m.role, m.grants, m.revokes).length,
      })),
      unavailableGyms: unavailable.map(({ tenant: g }) => ({
        id: g.id,
        name: g.name,
        status: g.status as 'SUSPENDED' | 'DEACTIVATED',
        reason: g.statusReason,
        since: g.statusChangedAt,
      })),
      support: c.support ? { since: c.support.since, endsAt: c.support.endsAt, readOnly: c.support.readOnly } : null,
    };
  }

  async switchTenant(tenantId: string) {
    const c = ctx();
    const m = await this.prisma.system.staffMembership.findUnique({
      where: { tenantId_userId: { tenantId, userId: c.userId! } },
      include: { tenant: true },
    });
    if (!m || m.status !== 'ACTIVE' || m.tenant.status !== 'ACTIVE') {
      throw new ForbiddenException('You do not have access to that gym');
    }
    // Switching to one of their own gyms ends a GymPin support visit.
    await this.prisma.system.$transaction(async (tx) => {
      await this.support.recordLeaving(tx);
      await tx.session.update({ where: { id: c.sessionId! }, data: { tenantId, supportSince: null } });
    });
  }

  // ---------- Self-service account ----------

  async updateProfile(input: z.infer<typeof updateProfileSchema>) {
    const userId = ctx().userId!;
    const user = await this.prisma.system.user.findUniqueOrThrow({ where: { id: userId } });
    const { before, after, changed } = diff(user, input);
    if (!changed.length) return this.me();
    await this.prisma.system.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        // A new phone number is unverified until confirmed.
        data: { ...input, ...(changed.includes('phone') ? { phoneVerifiedAt: null } : {}) },
      });
      await this.audit.log(
        { tenantId: null, action: 'user.profile_updated', entityType: 'User', entityId: userId, summary: `Updated profile (${changed.join(', ')})`, before, after },
        tx,
      );
    });
    if (input.fullName) ctx().userName = input.fullName;
    return this.me();
  }

  async changePassword(input: z.infer<typeof changePasswordSchema>) {
    const c = ctx();
    const user = await this.prisma.system.user.findUniqueOrThrow({ where: { id: c.userId! } });
    if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
      throw new AppError('INVALID_CREDENTIALS', 'Current password is incorrect', HttpStatus.BAD_REQUEST, {
        fieldErrors: { currentPassword: 'Incorrect password' },
      });
    }
    const passwordHash = await hashPassword(input.newPassword);
    await this.prisma.system.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      await this.audit.log({ tenantId: null, action: 'user.password_changed', entityType: 'User', entityId: user.id, summary: 'Changed password' }, tx);
    });
    const language = await staffLanguage(this.prisma.system, user, c.tenant?.id);
    void this.mail.send({ to: { email: user.email, name: user.fullName }, category: 'password-changed', ...passwordChanged(user.fullName, 'changed', language) });
    // Sign out other devices; keep this session.
    await this.sessions.revokeAllForUser(user.id, c.sessionId);
  }

  /** Always succeeds from the caller's point of view, so it cannot be used to discover accounts. */
  async requestPasswordReset(email: string, pageLanguage?: Language) {
    const user = await this.prisma.system.user.findUnique({ where: { email } });
    if (user && user.status !== 'SUSPENDED') await this.tokens.issue('PASSWORD_RESET', user, { pageLanguage });
  }

  async resetPassword(token: string, password: string) {
    const userId = await this.tokens.consume('PASSWORD_RESET', token);
    const passwordHash = await hashPassword(password);
    const store = ctx();
    const existing = await this.prisma.system.user.findUniqueOrThrow({ where: { id: userId } });
    const user = await this.prisma.system.$transaction(async (tx) => {
      const u = await tx.user.update({
        where: { id: userId },
        // Using the emailed link proves the address belongs to them.
        data: { passwordHash, emailVerifiedAt: existing.emailVerifiedAt ?? new Date() },
      });
      store.userId = u.id;
      store.userName = u.fullName;
      await this.audit.log({ tenantId: null, action: 'user.password_reset', entityType: 'User', entityId: u.id, summary: 'Reset password with emailed link' }, tx);
      return u;
    });
    await this.sessions.revokeAllForUser(user.id);
    void this.mail.send({ to: { email: user.email, name: user.fullName }, category: 'password-changed', ...passwordChanged(user.fullName, 'reset', await staffLanguage(this.prisma.system, user)) });
  }

  async requestEmailVerification() {
    const user = await this.prisma.system.user.findUniqueOrThrow({ where: { id: ctx().userId! } });
    if (user.emailVerifiedAt) return { alreadyVerified: true };
    await this.tokens.issue('EMAIL_VERIFY', user);
    return { alreadyVerified: false };
  }

  async verifyEmail(token: string) {
    const userId = await this.tokens.consume('EMAIL_VERIFY', token);
    const store = ctx();
    await this.prisma.system.$transaction(async (tx) => {
      const u = await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
      store.userId ??= u.id;
      store.userName ??= u.fullName;
      await this.audit.log({ tenantId: null, action: 'user.email_verified', entityType: 'User', entityId: u.id, summary: `Verified email ${u.email}` }, tx);
    });
  }
}
