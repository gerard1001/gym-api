import { HttpStatus, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, type Tenant, type TenantStatus } from '@prisma/client';
import type { z } from 'zod';
import { dateInTimezone, isLanguage, type adminScheduleDeletionSchema, type adminUpdateTenantSchema, type Language } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { config } from '../common/config';
import { withLease } from '../common/lease';
import { requestContext } from '../common/request-context';
import { MailService } from '../mail/mail.service';
import * as emails from '../mail/emails';
import { StorageService } from '../files/storage.service';

/** Days between scheduling a deletion and carrying it out (cancellable until then). */
export const DELETE_AFTER_DAYS = 30;
/** Longest warning period for a planned stop. */
const MAX_NOTICE_DAYS = 90;
const EVERY_MS = 15 * 60_000;

/** GymPin's own records about the gym, kept after it is deleted (with the gym's name). */
const KEEP_TABLES = new Set(['tenant_saas_subscriptions', 'saas_invoices', 'saas_payments']);

type Mail = { subject: string; html: string; text: string };

/**
 * Stopping, archiving, restoring and deleting gyms (platform admin). A stop can happen now or on a
 * date (the owner is warned at once). Deleting is only for archived gyms, 30 days after it is
 * asked for, and can be cancelled until then; a background run carries out what is due.
 */
@Injectable()
export class GymLifecycleService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(GymLifecycleService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly storage: StorageService,
  ) {}

  private get db() {
    return this.prisma.system;
  }

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.runDue(), EVERY_MS);
    this.timer.unref();
    setTimeout(() => void this.runDue(), 90_000).unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async load(id: string) {
    const t = await this.db.tenant.findUnique({ where: { id } });
    if (!t) throw notFound('Gym');
    if (t.deletedAt) throw new AppError('GYM_DELETED', 'This gym was deleted', HttpStatus.CONFLICT);
    return t;
  }

  /** Emails each active owner, in their language (else the gym's). Also used for directory listing decisions. */
  async tellOwners(t: Pick<Tenant, 'id' | 'defaultLanguage'>, build: (name: string | null, language: Language) => Mail, category: string) {
    const owners = await this.db.staffMembership.findMany({
      where: { tenantId: t.id, role: 'OWNER', status: 'ACTIVE' },
      select: { user: { select: { email: true, fullName: true, language: true } } },
    });
    const gym: Language = isLanguage(t.defaultLanguage) ? t.defaultLanguage : 'en';
    for (const { user } of owners) {
      await this.mail.send({ to: { email: user.email, name: user.fullName }, category, ...build(user.fullName, isLanguage(user.language) ? user.language : gym) });
    }
  }

  /**
   * ACTIVE restores the gym (and cancels a planned stop or deletion). SUSPENDED / DEACTIVATED
   * happen now, or at `at` (the owner is warned now and staff see it coming).
   */
  async changeStatus(id: string, input: z.infer<typeof adminUpdateTenantSchema>) {
    const t = await this.load(id);
    const now = new Date();
    if (input.status === 'ACTIVE') {
      const wasStopped = t.status !== 'ACTIVE';
      await this.db.$transaction(async (tx) => {
        await tx.tenant.update({
          where: { id },
          data: { status: 'ACTIVE', statusReason: null, ...(wasStopped ? { statusChangedAt: now } : {}), pendingStatus: null, pendingStatusAt: null, pendingReason: null, deleteAt: null, deletionReason: null },
        });
        await this.audit.log(
          {
            tenantId: id,
            action: wasStopped ? 'tenant.status_changed' : 'tenant.stop_cancelled',
            entityType: 'Tenant',
            entityId: id,
            summary: wasStopped ? `Platform admin restored the gym (${t.status} → ACTIVE)${t.deleteAt ? ', deletion cancelled' : ''}` : 'Platform admin cancelled the planned stop',
            before: { status: t.status, pendingStatus: t.pendingStatus, deleteAt: t.deleteAt },
            after: { status: 'ACTIVE' },
            reason: input.reason,
          },
          tx,
        );
      });
      if (wasStopped && input.notifyOwner) await this.tellOwners(t, (name, language) => emails.gymActiveAgain({ language, name, gymName: t.name, url: config.webOrigin }), 'gym-active');
      return this.present(await this.load(id));
    }

    const at = input.at ? new Date(input.at) : null;
    if (at && at.getTime() > now.getTime() + 60_000) {
      if (at.getTime() > now.getTime() + MAX_NOTICE_DAYS * 86_400_000) {
        throw new AppError('VALIDATION_FAILED', `Plan it within ${MAX_NOTICE_DAYS} days`, 400, { fieldErrors: { at: 'Too far ahead' } });
      }
      if (t.status === input.status) throw new AppError('ALREADY_IN_STATUS', `The gym is already ${input.status.toLowerCase()}`, HttpStatus.CONFLICT);
      await this.db.$transaction(async (tx) => {
        await tx.tenant.update({ where: { id }, data: { pendingStatus: input.status, pendingStatusAt: at, pendingReason: input.reason } });
        await this.audit.log(
          { tenantId: id, action: 'tenant.stop_scheduled', entityType: 'Tenant', entityId: id, summary: `Platform admin planned ${input.status} for ${at.toISOString()}`, after: { pendingStatus: input.status, pendingStatusAt: at }, reason: input.reason },
          tx,
        );
      });
      const on = dateInTimezone(at, t.timezone);
      if (input.notifyOwner) await this.tellOwners(t, (name, language) => emails.gymStopping({ language, name, gymName: t.name, url: config.webOrigin, status: input.status as 'SUSPENDED' | 'DEACTIVATED', reason: input.reason, on }), 'gym-stop-warning');
      return this.present(await this.load(id));
    }
    await this.applyStop(t, input.status, input.reason, input.notifyOwner);
    return this.present(await this.load(id));
  }

  private async applyStop(t: Tenant, status: Exclude<TenantStatus, 'ACTIVE'>, reason: string, notify: boolean) {
    const now = new Date();
    await this.db.$transaction(async (tx) => {
      await tx.tenant.update({
        where: { id: t.id },
        data: {
          status,
          statusReason: reason,
          statusChangedAt: now,
          pendingStatus: null,
          pendingStatusAt: null,
          pendingReason: null,
          // Deleting needs an archived gym: un-archiving (to suspended) cancels it.
          ...(status !== 'DEACTIVATED' ? { deleteAt: null, deletionReason: null } : {}),
        },
      });
      await this.audit.log(
        {
          tenantId: t.id,
          action: 'tenant.status_changed',
          entityType: 'Tenant',
          entityId: t.id,
          summary: `Gym status ${t.status} → ${status}${t.pendingStatus ? ' (as planned)' : ''}`,
          before: { status: t.status },
          after: { status },
          reason,
        },
        tx,
      );
    });
    if (notify && t.status !== status) {
      await this.tellOwners(t, (name, language) => emails.gymStopping({ language, name, gymName: t.name, url: config.webOrigin, status, reason, on: null }), 'gym-stopped');
    }
  }

  async cancelPending(id: string) {
    const t = await this.load(id);
    if (!t.pendingStatus) throw new AppError('NOTHING_PLANNED', 'No stop is planned for this gym', HttpStatus.CONFLICT);
    await this.db.$transaction(async (tx) => {
      await tx.tenant.update({ where: { id }, data: { pendingStatus: null, pendingStatusAt: null, pendingReason: null } });
      await this.audit.log({ tenantId: id, action: 'tenant.stop_cancelled', entityType: 'Tenant', entityId: id, summary: `Platform admin cancelled the planned ${t.pendingStatus}`, before: { pendingStatus: t.pendingStatus, pendingStatusAt: t.pendingStatusAt } }, tx);
    });
    return this.present(await this.load(id));
  }

  /** Archived gyms only; the admin types the gym's name. Carried out DELETE_AFTER_DAYS later. */
  async scheduleDeletion(id: string, input: z.infer<typeof adminScheduleDeletionSchema>) {
    const t = await this.load(id);
    if (t.status !== 'DEACTIVATED') throw new AppError('NOT_ARCHIVED', 'Archive the gym first (status DEACTIVATED), then schedule its deletion', HttpStatus.CONFLICT);
    if (t.deleteAt) throw new AppError('ALREADY_SCHEDULED', 'Deletion is already scheduled', HttpStatus.CONFLICT);
    if (input.confirmName.trim().toLowerCase() !== t.name.trim().toLowerCase()) {
      throw new AppError('VALIDATION_FAILED', 'Type the gym’s name exactly to confirm', 400, { fieldErrors: { confirmName: 'Does not match the gym’s name' } });
    }
    const deleteAt = new Date(Date.now() + DELETE_AFTER_DAYS * 86_400_000);
    await this.db.$transaction(async (tx) => {
      await tx.tenant.update({ where: { id }, data: { deleteAt, deletionReason: input.reason } });
      await this.audit.log({ tenantId: id, action: 'tenant.deletion_scheduled', entityType: 'Tenant', entityId: id, summary: `Platform admin scheduled deletion for ${deleteAt.toISOString()}`, reason: input.reason }, tx);
    });
    if (input.notifyOwner) {
      const on = dateInTimezone(deleteAt, t.timezone);
      await this.tellOwners(t, (name, language) => emails.gymDeletionScheduled({ language, name, gymName: t.name, url: config.webOrigin, on, reason: input.reason }), 'gym-deletion-scheduled');
    }
    return this.present(await this.load(id));
  }

  async cancelDeletion(id: string) {
    const t = await this.load(id);
    if (!t.deleteAt) throw new AppError('NOTHING_PLANNED', 'No deletion is scheduled for this gym', HttpStatus.CONFLICT);
    await this.db.$transaction(async (tx) => {
      await tx.tenant.update({ where: { id }, data: { deleteAt: null, deletionReason: null } });
      await this.audit.log({ tenantId: id, action: 'tenant.deletion_cancelled', entityType: 'Tenant', entityId: id, summary: 'Platform admin cancelled the deletion' }, tx);
    });
    return this.present(await this.load(id));
  }

  /** Planned stops and deletions that are due (one server at a time). */
  async runDue(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      // A background run (no request): audit entries are written as by the system.
      await requestContext.run({ permissions: new Set() }, () => this.runDueNow(now));
    } catch (e) {
      // Runs from a timer: an error here (e.g. the database is unreachable) must not stop the server.
      this.log.error(`Gym lifecycle run failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.running = false;
    }
  }

  private async runDueNow(now: Date) {
    {
      await withLease(this.db, 'gym-lifecycle', 60, async () => {
        const stops = await this.db.tenant.findMany({ where: { deletedAt: null, pendingStatusAt: { lte: now } } });
        for (const t of stops) {
          try {
            await this.applyStop(t, t.pendingStatus as Exclude<TenantStatus, 'ACTIVE'>, t.pendingReason ?? 'Planned by GymPin', true);
          } catch (e) {
            this.log.error(`Planned stop of ${t.id} failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        const due = await this.db.tenant.findMany({ where: { deletedAt: null, status: 'DEACTIVATED', deleteAt: { lte: now } }, select: { id: true } });
        for (const t of due) {
          try {
            await this.purge(t.id);
          } catch (e) {
            this.log.error(`Deleting gym ${t.id} failed (will retry): ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      });
    }
  }

  /** Tables holding gym data, children before parents, from the database's own foreign keys. */
  private async deleteOrder() {
    const tables = (await this.db.$queryRaw<{ t: string }[]>`
      SELECT table_name AS t FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenantId'`).map((r) => r.t).filter((t) => !KEEP_TABLES.has(t));
    const set = new Set(tables);
    const fks = await this.db.$queryRaw<{ child: string; parent: string; col: string; nullable: boolean }[]>`
      SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent, a.attname AS col, NOT a.attnotnull AS nullable
      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace`;
    const clean = (n: string) => n.replace(/^"|"$/g, '');
    const edges = fks.map((f) => ({ ...f, child: clean(f.child), parent: clean(f.parent) })).filter((f) => set.has(f.child) && set.has(f.parent));
    // Links inside one table, or in a loop, are cleared first (only nullable ones can be).
    const loops = edges.filter((e) => e.child === e.parent);
    const order: string[] = [];
    const remaining = new Set(tables);
    let cut = [...loops];
    while (remaining.size) {
      const ready = [...remaining].filter((t) => !edges.some((e) => e.parent === t && e.child !== t && remaining.has(e.child)));
      if (!ready.length) {
        // A cycle between tables: clear its nullable links, then continue.
        const inCycle = edges.filter((e) => e.child !== e.parent && remaining.has(e.child) && remaining.has(e.parent) && e.nullable);
        if (!inCycle.length) throw new Error(`Cannot order the delete: ${[...remaining].join(', ')}`);
        cut = [...cut, ...inCycle];
        for (const e of inCycle) edges.splice(edges.indexOf(e), 1);
        continue;
      }
      for (const t of ready.sort()) {
        order.push(t);
        remaining.delete(t);
      }
    }
    return { order, cut: cut.filter((e) => e.nullable) };
  }

  /**
   * Erases a gym: every row with its tenantId (except GymPin's own billing records), its files, and
   * its contact details. The tenant row stays with the name only, so GymPin's invoices still say who
   * they were for.
   */
  async purge(id: string) {
    const t = await this.db.tenant.findUniqueOrThrow({ where: { id } });
    if (t.deletedAt) return;
    if (t.status !== 'DEACTIVATED' || !t.deleteAt) throw new Error('Only an archived gym with a scheduled deletion can be deleted');
    const { order, cut } = await this.deleteOrder();
    const counts: Record<string, number> = {};
    await this.db.$transaction(
      async (tx) => {
        for (const e of cut) await tx.$executeRawUnsafe(`UPDATE "${e.child}" SET "${e.col}" = NULL WHERE "tenantId" = $1::uuid AND "${e.col}" IS NOT NULL`, id);
        for (const table of order) {
          const n = await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1::uuid`, id);
          if (n) counts[table] = n;
        }
        await tx.tenant.update({
          where: { id },
          data: {
            deletedAt: new Date(),
            deleteAt: null,
            slug: `deleted-${id}`,
            email: '',
            phone: '',
            address: null,
            logoPath: null,
            coverImagePath: null,
            isListed: false,
            tagline: null,
            description: null,
            city: null,
            district: null,
            sector: null,
            latitude: null,
            longitude: null,
            openingHours: null,
            socialLinks: Prisma.DbNull,
            paymentDetails: Prisma.DbNull,
            amenities: [],
            activities: [],
            brandColor: null,
            pendingStatus: null,
            pendingStatusAt: null,
            pendingReason: null,
            listingReview: null,
            listingSubmittedAt: null,
            listingReviewReason: null,
            listingReviewedAt: null,
            listingReviewedById: null,
            listingHiddenAt: null,
            listingHiddenReason: null,
          },
        });
        await this.audit.log(
          { tenantId: null, action: 'tenant.deleted', entityType: 'Tenant', entityId: id, summary: `Deleted the gym "${t.name}" as scheduled`, after: { rows: counts }, reason: t.deletionReason },
          tx,
        );
      },
      { timeout: 10 * 60_000, maxWait: 30_000 },
    );
    // Files last: if this fails, the next run cannot redo the rows, so log and leave it to the admin.
    try {
      const files = await this.storage.removeTenant(id);
      this.log.log(`Deleted gym ${id}: ${Object.values(counts).reduce((a, b) => a + b, 0)} rows, ${files} files`);
    } catch (e) {
      this.log.error(`Gym ${id} deleted, but its files could not be removed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  present(t: Tenant) {
    return {
      id: t.id,
      name: t.name,
      status: t.status,
      statusReason: t.statusReason,
      statusChangedAt: t.statusChangedAt,
      pendingStatus: t.pendingStatus,
      pendingStatusAt: t.pendingStatusAt,
      pendingReason: t.pendingReason,
      deleteAt: t.deleteAt,
      deletionReason: t.deletionReason,
      deletedAt: t.deletedAt,
    };
  }
}
