import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma, Tenant } from '@prisma/client';
import type { z } from 'zod';
import type {
  adminListingListQuerySchema,
  adminListingReportListQuerySchema,
  Language,
  ListingFilter,
  ListingReportAction,
  resolveListingReportSchema,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { GymLifecycleService } from '../admin/gym-lifecycle.service';
import { AppError, notFound } from '../common/errors';
import { config } from '../common/config';
import { ctx, currentTenant } from '../common/request-context';
import * as emails from '../mail/emails';
import { isLive } from '../public/directory-helpers';
import { submitForReview } from './listing-state';

const openReports = { where: { resolvedAt: null } } as const;

const rowInclude = {
  listingReviewedBy: { select: { fullName: true } },
  staff: {
    where: { role: 'OWNER', status: 'ACTIVE' },
    orderBy: { createdAt: 'asc' },
    take: 1,
    select: { user: { select: { fullName: true, email: true, phone: true, emailVerifiedAt: true } } },
  },
  _count: { select: { galleryImages: true, plans: { where: { status: 'ACTIVE', isPublic: true } }, listingReports: openReports } },
} satisfies Prisma.TenantInclude;
type RowTenant = Prisma.TenantGetPayload<{ include: typeof rowInclude }>;

const FILTERS: Record<ListingFilter, Prisma.TenantWhereInput> = {
  PENDING: { listingReview: 'PENDING' },
  APPROVED: { listingReview: 'APPROVED', listingHiddenAt: null },
  REJECTED: { listingReview: 'REJECTED' },
  HIDDEN: { listingHiddenAt: { not: null } },
};
const ORDER: Record<ListingFilter, Prisma.TenantOrderByWithRelationInput[]> = {
  // The review queue: oldest request first.
  PENDING: [{ listingSubmittedAt: 'asc' }, { createdAt: 'asc' }],
  APPROVED: [{ listingReviewedAt: { sort: 'desc', nulls: 'last' } }, { name: 'asc' }],
  REJECTED: [{ listingReviewedAt: { sort: 'desc', nulls: 'last' } }, { name: 'asc' }],
  HIDDEN: [{ listingHiddenAt: 'desc' }],
};

const reportInclude = {
  resolvedBy: { select: { fullName: true } },
  tenant: {
    select: {
      id: true,
      name: true,
      slug: true,
      isListed: true,
      status: true,
      listingReview: true,
      listingHiddenAt: true,
      _count: { select: { listingReports: openReports } },
    },
  },
} satisfies Prisma.GymListingReportInclude;
type ReportRow = Prisma.GymListingReportGetPayload<{ include: typeof reportInclude }>;

/**
 * GymPin's review of gyms before they appear in the public directory, take-downs, and visitors'
 * reports. Owners are emailed every decision (with the reason); every decision is audited on the gym.
 */
@Injectable()
export class ListingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly lifecycle: GymLifecycleService,
  ) {}

  private get db() {
    return this.prisma.system;
  }

  private async load(id: string) {
    const t = await this.db.tenant.findUnique({ where: { id } });
    if (!t || t.deletedAt) throw notFound('Gym');
    return t;
  }

  private presentRow(t: RowTenant) {
    const owner = t.staff[0]?.user;
    return {
      tenantId: t.id,
      name: t.name,
      slug: t.slug,
      city: t.city,
      district: t.district,
      sector: t.sector,
      phone: t.phone,
      email: t.email,
      status: t.status,
      isListed: t.isListed,
      review: t.listingReview,
      reviewReason: t.listingReviewReason,
      submittedAt: t.listingSubmittedAt,
      reviewedAt: t.listingReviewedAt,
      reviewedBy: t.listingReviewedBy?.fullName ?? null,
      hiddenAt: t.listingHiddenAt,
      hiddenReason: t.listingHiddenReason,
      live: isLive(t),
      createdAt: t.createdAt,
      owner: owner ? { fullName: owner.fullName, email: owner.email, phone: owner.phone, emailVerified: !!owner.emailVerifiedAt } : null,
      hasLocation: t.latitude != null && t.longitude != null,
      hasLogo: !!t.logoPath,
      hasCover: !!t.coverImagePath,
      plans: t._count.plans,
      photos: t._count.galleryImages,
      openReports: t._count.listingReports,
    };
  }

  async row(id: string) {
    const t = await this.db.tenant.findFirst({ where: { id, deletedAt: null }, include: rowInclude });
    if (!t) throw notFound('Gym');
    return this.presentRow(t);
  }

  async list(q: z.infer<typeof adminListingListQuerySchema>) {
    const where: Prisma.TenantWhereInput = {
      deletedAt: null,
      ...FILTERS[q.status],
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { slug: { contains: q.q.toLowerCase() } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.tenant.findMany({ where, orderBy: ORDER[q.status], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: rowInclude }),
      this.db.tenant.count({ where }),
    ]);
    return { items: rows.map((t) => this.presentRow(t)), total, page: q.page, pageSize: q.pageSize };
  }

  async summary() {
    const count = (f: ListingFilter) => this.db.tenant.count({ where: { deletedAt: null, ...FILTERS[f] } });
    const [pending, approved, rejected, hidden, reports] = await Promise.all([
      count('PENDING'),
      count('APPROVED'),
      count('REJECTED'),
      count('HIDDEN'),
      this.db.gymListingReport.count({ where: { resolvedAt: null, tenant: { deletedAt: null } } }),
    ]);
    return { pending, approved, rejected, hidden, openReports: reports };
  }

  /**
   * Changes the listing only if it is still in the state that was checked (two admins deciding at
   * once, or the owner withdrawing meanwhile: the second one gets a conflict), and audits it.
   */
  private async decide(
    t: Tenant,
    from: Prisma.TenantWhereInput,
    data: Prisma.TenantUncheckedUpdateInput,
    entry: { action: string; summary: string; reason?: string; after?: unknown },
    tx?: Prisma.TransactionClient,
  ) {
    const run = async (db: Prisma.TransactionClient) => {
      const n = await db.tenant.updateMany({ where: { id: t.id, deletedAt: null, ...from }, data });
      if (!n.count) throw new AppError('LISTING_CHANGED', 'This listing just changed: reload and try again', HttpStatus.CONFLICT);
      await this.audit.log(
        {
          tenantId: t.id,
          action: entry.action,
          entityType: 'Tenant',
          entityId: t.id,
          summary: entry.summary,
          before: { isListed: t.isListed, listingReview: t.listingReview, listingHiddenAt: t.listingHiddenAt },
          after: entry.after,
          reason: entry.reason,
        },
        db,
      );
    };
    if (tx) await run(tx);
    else await this.db.$transaction(run);
  }

  private tell(t: Tenant, category: string, build: (language: Language) => { subject: string; html: string; text: string }) {
    return this.lifecycle.tellOwners(t, (_name, language) => build(language), category);
  }

  private pageUrl = () => `${config.webOrigin}/page`;

  /** Pending (or earlier rejected) → in the directory, as soon as the owner's listing is on. */
  async approve(id: string) {
    const t = await this.load(id);
    if (t.listingReview === 'APPROVED') throw new AppError('ALREADY_APPROVED', 'This gym is already approved', HttpStatus.CONFLICT);
    if (!t.listingReview) throw new AppError('NOT_SUBMITTED', 'The gym has not asked to be listed', HttpStatus.CONFLICT);
    await this.decide(
      t,
      { listingReview: t.listingReview },
      { listingReview: 'APPROVED', listingReviewReason: null, listingReviewedAt: new Date(), listingReviewedById: ctx().userId ?? null },
      { action: 'listing.approved', summary: 'GymPin approved the gym for the public directory', after: { listingReview: 'APPROVED' } },
    );
    await this.tell(t, 'listing-approved', (language) =>
      emails.listingApproved({ language, gymName: t.name, listed: t.isListed, url: t.isListed ? `${config.webOrigin}/gyms/${t.slug}` : this.pageUrl() }),
    );
    return this.row(id);
  }

  /** Pending → not approved; the owner sees the reason and can ask again after fixing it. */
  async reject(id: string, reason: string) {
    const t = await this.load(id);
    if (t.listingReview === 'APPROVED') throw new AppError('ALREADY_APPROVED', 'This gym is already in the directory: hide it instead', HttpStatus.CONFLICT);
    if (t.listingReview === 'REJECTED') throw new AppError('ALREADY_REJECTED', 'This gym was already not approved', HttpStatus.CONFLICT);
    if (!t.listingReview) throw new AppError('NOT_SUBMITTED', 'The gym has not asked to be listed', HttpStatus.CONFLICT);
    await this.decide(
      t,
      { listingReview: 'PENDING' },
      { listingReview: 'REJECTED', listingReviewReason: reason, listingReviewedAt: new Date(), listingReviewedById: ctx().userId ?? null },
      { action: 'listing.rejected', summary: 'GymPin did not approve the gym for the public directory', reason, after: { listingReview: 'REJECTED' } },
    );
    await this.tell(t, 'listing-rejected', (language) => emails.listingRejected({ language, gymName: t.name, reason, url: this.pageUrl() }));
    return this.row(id);
  }

  /** Takes an approved gym off the directory (it keeps working); its open reports are resolved as HIDE. */
  async hide(id: string, reason: string, note: string | null = null) {
    const t = await this.load(id);
    if (t.listingReview !== 'APPROVED') throw new AppError('NOT_APPROVED', 'Only an approved gym can be hidden: reject it instead', HttpStatus.CONFLICT);
    if (t.listingHiddenAt) throw new AppError('ALREADY_HIDDEN', 'This gym is already hidden', HttpStatus.CONFLICT);
    const now = new Date();
    await this.db.$transaction(async (tx) => {
      await this.decide(
        t,
        { listingReview: 'APPROVED', listingHiddenAt: null },
        { listingHiddenAt: now, listingHiddenReason: reason },
        { action: 'listing.hidden', summary: 'GymPin took the gym off the public directory', reason, after: { listingHiddenAt: now } },
        tx,
      );
      await this.resolveOpenReports(tx, t.id, 'HIDE', note, now);
    });
    await this.tell(t, 'listing-hidden', (language) => emails.listingHidden({ language, gymName: t.name, reason, url: this.pageUrl() }));
    return this.row(id);
  }

  async unhide(id: string) {
    const t = await this.load(id);
    if (!t.listingHiddenAt) throw new AppError('NOT_HIDDEN', 'This gym is not hidden', HttpStatus.CONFLICT);
    await this.decide(
      t,
      { listingHiddenAt: { not: null } },
      { listingHiddenAt: null, listingHiddenReason: null },
      { action: 'listing.unhidden', summary: 'GymPin put the gym back in the public directory', after: { listingHiddenAt: null } },
    );
    await this.tell(t, 'listing-restored', (language) => emails.listingRestored({ language, gymName: t.name, url: this.pageUrl() }));
    return this.row(id);
  }

  private resolveOpenReports(tx: Prisma.TransactionClient, tenantId: string, resolution: ListingReportAction, note: string | null, at: Date) {
    return tx.gymListingReport.updateMany({
      where: { tenantId, resolvedAt: null },
      data: { resolvedAt: at, resolvedById: ctx().userId ?? null, resolution, resolutionNote: note },
    });
  }

  // ---------- Owner ----------

  /** "Ask for a review again" (My gym page): listing on, never asked or not approved → PENDING. */
  async resubmit() {
    const t = await this.load(currentTenant().id);
    if (!t.isListed) throw new AppError('NOT_LISTED', 'Turn on "List my gym in the directory" first', HttpStatus.CONFLICT);
    if (t.listingReview === 'PENDING') throw new AppError('ALREADY_PENDING', 'GymPin is already reviewing your page', HttpStatus.CONFLICT);
    if (t.listingReview === 'APPROVED') throw new AppError('ALREADY_APPROVED', 'Your gym is already approved', HttpStatus.CONFLICT);
    await this.decide(t, { isListed: true, listingReview: t.listingReview }, submitForReview(), {
      action: 'listing.submitted',
      summary: 'Asked GymPin to review the gym page again for the public directory',
      after: { listingReview: 'PENDING' },
    });
  }

  // ---------- Visitors' reports ----------

  private presentReport(r: ReportRow) {
    return {
      id: r.id,
      reason: r.reason,
      details: r.details,
      contact: r.contact,
      createdAt: r.createdAt,
      resolvedAt: r.resolvedAt,
      resolution: r.resolution as ListingReportAction | null,
      resolutionNote: r.resolutionNote,
      resolvedBy: r.resolvedBy?.fullName ?? null,
      gym: {
        id: r.tenant.id,
        name: r.tenant.name,
        slug: r.tenant.slug,
        live: isLive(r.tenant),
        hidden: !!r.tenant.listingHiddenAt,
        openReports: r.tenant._count.listingReports,
      },
    };
  }

  async reports(q: z.infer<typeof adminListingReportListQuerySchema>) {
    const where: Prisma.GymListingReportWhereInput = {
      resolvedAt: q.status === 'OPEN' ? null : { not: null },
      tenant: { deletedAt: null },
      ...(q.tenantId ? { tenantId: q.tenantId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.gymListingReport.findMany({
        where,
        orderBy: q.status === 'OPEN' ? { createdAt: 'desc' } : { resolvedAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: reportInclude,
      }),
      this.db.gymListingReport.count({ where }),
    ]);
    return { items: rows.map((r) => this.presentReport(r)), total, page: q.page, pageSize: q.pageSize };
  }

  /** DISMISS this report, or HIDE the gym (resolving all its open reports; an already hidden gym just has them resolved). */
  async resolveReport(id: string, input: z.infer<typeof resolveListingReportSchema>) {
    const r = await this.db.gymListingReport.findUnique({ where: { id } });
    if (!r) throw notFound('Report');
    if (r.resolvedAt) throw new AppError('ALREADY_RESOLVED', 'This report was already handled', HttpStatus.CONFLICT);
    const t = await this.load(r.tenantId);
    const now = new Date();
    if (input.action === 'HIDE' && !t.listingHiddenAt) {
      await this.hide(t.id, input.reason, input.note);
    } else {
      await this.db.$transaction(async (tx) => {
        if (input.action === 'HIDE') await this.resolveOpenReports(tx, t.id, 'HIDE', input.note, now);
        else
          await tx.gymListingReport.update({
            where: { id },
            data: { resolvedAt: now, resolvedById: ctx().userId ?? null, resolution: 'DISMISS', resolutionNote: input.note },
          });
        await this.audit.log(
          {
            tenantId: t.id,
            action: input.action === 'HIDE' ? 'listing_report.resolved' : 'listing_report.dismissed',
            entityType: 'GymListingReport',
            entityId: id,
            summary: input.action === 'HIDE' ? 'GymPin closed the reports on the gym (already hidden)' : `GymPin dismissed a visitor's report (${r.reason})`,
            reason: input.note,
          },
          tx,
        );
      });
    }
    return this.presentReport(await this.db.gymListingReport.findUniqueOrThrow({ where: { id }, include: reportInclude }));
  }
}
