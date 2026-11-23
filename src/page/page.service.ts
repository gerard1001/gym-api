import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type GymPost } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  type galleryImageSchema,
  type galleryOrderSchema,
  type GymAmenity,
  type gymPageSchema,
  pageSlug,
  plainToRichText,
  RESERVED_SLUGS,
  keepRichTextImages,
  renderRichText,
  RICH_TEXT_MAX_IMAGES,
  richTextExcerpt,
  richTextImages,
  richTextToPlain,
  type gymPostListQuerySchema,
  type gymPostSchema,
  type PostVisibility,
  type staffPageProfileSchema,
  type updateGymPostSchema,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { config } from '../common/config';
import { ctx, currentTenant } from '../common/request-context';
import { zonedDayStart } from '../common/tz';
import { StorageService } from '../files/storage.service';
import { signedMediaUrl } from '../files/signed-media';
import QRCode from 'qrcode';
import { listingStatus } from '../listings/listing-state';

const MAX_GALLERY = 24;
/** Earlier addresses kept working (oldest dropped beyond this). */
const MAX_ALIASES = 10;
const MAX_POST_IMAGES = 4;

export type PostStatus = 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'EXPIRED' | 'HIDDEN';
export type SocialLinks = Partial<Record<'instagram' | 'facebook' | 'tiktok' | 'x' | 'youtube' | 'website' | 'whatsapp', string | null>>;

export function postStatus(p: Pick<GymPost, 'hiddenAt' | 'publishAt' | 'expiresAt'>, now = new Date()): PostStatus {
  if (p.hiddenAt) return 'HIDDEN';
  if (!p.publishAt) return 'DRAFT';
  if (p.publishAt > now) return 'SCHEDULED';
  if (p.expiresAt && p.expiresAt <= now) return 'EXPIRED';
  return 'PUBLISHED';
}

/** Posts visible now (published, not expired, not taken down), for these audiences. */
export function liveWhere(tenantId: string, visibilities: PostVisibility[]): Prisma.GymPostWhereInput {
  const now = new Date();
  return { tenantId, hiddenAt: null, publishAt: { lte: now }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }], visibility: { in: visibilities } };
}

const fileName = (path: string) => path.split('/')[1];

/**
 * The gym page: amenities, activities, social links, brand colour, gallery, trainers and posts.
 * Staff edit it here; the public page and the member page read it.
 */
@Injectable()
export class PageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  private staffUrl = (path: string | null | undefined) => (path ? `/api/files/${path}` : null);

  // ---------- Editor ----------

  async get() {
    const tenant = currentTenant();
    const t = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
    const [gallery, staff, counts] = await Promise.all([
      this.prisma.db.gymImage.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }),
      this.prisma.db.staffMembership.findMany({
        where: { status: 'ACTIVE' },
        include: { user: { select: { fullName: true } }, profile: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.db.gymPost.findMany({ select: { hiddenAt: true, publishAt: true, expiresAt: true } }),
    ]);
    const statuses = counts.map((p) => postStatus(p));
    return {
      slug: t.slug,
      isListed: t.isListed,
      listing: listingStatus(t),
      /** Where visitors see it (when listed). */
      publicUrl: `${config.webOrigin}/gyms/${t.slug}`,
      /** Earlier addresses that still lead to the page. */
      oldAddresses: (await this.prisma.system.tenantSlugAlias.findMany({ where: { tenantId: t.id }, orderBy: { createdAt: 'desc' }, select: { slug: true } })).map((a) => a.slug),
      logoUrl: this.staffUrl(t.logoPath),
      coverUrl: this.staffUrl(t.coverImagePath),
      amenities: t.amenities as GymAmenity[],
      activities: t.activities,
      socialLinks: (t.socialLinks as SocialLinks | null) ?? {},
      brandColor: t.brandColor,
      gallery: gallery.map((g) => ({ id: g.id, url: this.staffUrl(g.path)!, caption: g.caption, sortOrder: g.sortOrder })),
      trainers: staff.map((s) => ({
        staffId: s.id,
        name: s.user.fullName,
        role: s.role,
        jobTitle: s.profile?.jobTitle ?? null,
        showOnPage: s.profile?.showOnPage ?? false,
        publicBio: s.profile?.publicBio ?? null,
        specialties: s.profile?.specialties ?? [],
        photoUrl: this.staffUrl(s.profile?.photoPath),
      })),
      posts: {
        published: statuses.filter((x) => x === 'PUBLISHED').length,
        scheduled: statuses.filter((x) => x === 'SCHEDULED').length,
        drafts: statuses.filter((x) => x === 'DRAFT').length,
        hidden: statuses.filter((x) => x === 'HIDDEN').length,
      },
    };
  }

  async update(input: z.infer<typeof gymPageSchema>) {
    const tenant = currentTenant();
    const data: Prisma.TenantUpdateInput = {
      ...(input.amenities ? { amenities: input.amenities } : {}),
      ...(input.activities ? { activities: input.activities } : {}),
      ...(input.socialLinks ? { socialLinks: Object.fromEntries(Object.entries(input.socialLinks).filter(([, v]) => v)) as Prisma.InputJsonValue } : {}),
      ...(input.brandColor !== undefined ? { brandColor: input.brandColor?.toLowerCase() ?? null } : {}),
    };
    await this.prisma.system.tenant.update({ where: { id: tenant.id }, data });
    await this.audit.log({
      action: 'page.updated',
      entityType: 'Tenant',
      entityId: tenant.id,
      summary: `Updated the gym page (${Object.keys(data).join(', ')})`,
    });
    return this.get();
  }

  // ---------- Page address ----------

  /** Is this address free for the current gym? */
  async checkSlug(raw: string) {
    const parsed = pageSlug.safeParse(raw);
    if (!parsed.success) return { slug: raw, available: false, reason: parsed.error.issues[0].message };
    const slug = parsed.data;
    const tenantId = currentTenant().id;
    if ((RESERVED_SLUGS as readonly string[]).includes(slug)) return { slug, available: false, reason: 'This address is reserved' };
    const [owner, alias] = await Promise.all([
      this.prisma.system.tenant.findUnique({ where: { slug }, select: { id: true } }),
      this.prisma.system.tenantSlugAlias.findUnique({ where: { slug }, select: { tenantId: true } }),
    ]);
    if (owner?.id === tenantId) return { slug, available: false, reason: 'This is already your address' };
    if (owner || (alias && alias.tenantId !== tenantId)) return { slug, available: false, reason: 'Another gym uses this address' };
    return { slug, available: true, reason: null };
  }

  /** Changes the page address; the old one keeps working (it points to the new one). */
  async setSlug(raw: string) {
    const check = await this.checkSlug(raw);
    if (!check.available) throw new AppError('SLUG_TAKEN', check.reason ?? 'Not available', HttpStatus.CONFLICT, { fieldErrors: { slug: check.reason } });
    const tenantId = currentTenant().id;
    const t = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { slug: true } });
    try {
      await this.prisma.system.$transaction(async (tx) => {
        // Taking back one of our own old addresses: it is no longer an alias.
        await tx.tenantSlugAlias.deleteMany({ where: { slug: check.slug, tenantId } });
        await tx.tenantSlugAlias.upsert({ where: { slug: t.slug }, create: { slug: t.slug, tenantId }, update: {} });
        await tx.tenant.update({ where: { id: tenantId }, data: { slug: check.slug } });
        const aliases = await tx.tenantSlugAlias.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, select: { slug: true } });
        if (aliases.length > MAX_ALIASES) await tx.tenantSlugAlias.deleteMany({ where: { slug: { in: aliases.slice(MAX_ALIASES).map((a) => a.slug) } } });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new AppError('SLUG_TAKEN', 'Another gym just took this address', HttpStatus.CONFLICT, { fieldErrors: { slug: 'Taken' } });
      throw e;
    }
    await this.audit.log({ action: 'page.address_changed', entityType: 'Tenant', entityId: tenantId, summary: `Changed the page address from ${t.slug} to ${check.slug} (the old one still works)` });
    return this.get();
  }

  /** A QR code (PNG) that opens the public page — for posters and the front desk. */
  async qr() {
    const t = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: currentTenant().id }, select: { slug: true } });
    const png = await QRCode.toBuffer(`${config.webOrigin}/gyms/${t.slug}`, { type: 'png', width: 1024, margin: 2, errorCorrectionLevel: 'M' });
    return { png, filename: `${t.slug}-qr.png` };
  }

  // ---------- Gallery ----------

  async addImage(file: Express.Multer.File | undefined, caption?: string | null) {
    const count = await this.prisma.db.gymImage.count();
    if (count >= MAX_GALLERY) throw new AppError('GALLERY_FULL', `The gallery holds ${MAX_GALLERY} photos — remove one first`, HttpStatus.CONFLICT);
    const path = await this.storage.saveImage(currentTenant().id, file, 'photo');
    await this.prisma.db.gymImage.create({ data: { tenantId: currentTenant().id, path, caption: caption?.trim().slice(0, 160) || null, sortOrder: count } });
    await this.audit.log({ action: 'page.photo_added', entityType: 'Tenant', entityId: currentTenant().id, summary: 'Added a photo to the gym page' });
    return this.get();
  }

  async updateImage(id: string, input: z.infer<typeof galleryImageSchema>) {
    const g = await this.prisma.db.gymImage.findUnique({ where: { id } });
    if (!g) throw notFound('Photo');
    await this.prisma.db.gymImage.update({ where: { id }, data: { caption: input.caption ?? null } });
    return this.get();
  }

  async orderImages(input: z.infer<typeof galleryOrderSchema>) {
    const all = await this.prisma.db.gymImage.findMany({ select: { id: true } });
    const known = new Set(all.map((g) => g.id));
    if (input.ids.length !== all.length || input.ids.some((id) => !known.has(id))) {
      throw new AppError('VALIDATION_FAILED', 'Send every photo id once, in the new order', 400, { fieldErrors: { ids: 'Must list every photo' } });
    }
    await this.prisma.db.$transaction(input.ids.map((id, i) => this.prisma.db.gymImage.update({ where: { id }, data: { sortOrder: i } })));
    return this.get();
  }

  async removeImage(id: string) {
    const g = await this.prisma.db.gymImage.findUnique({ where: { id } });
    if (!g) throw notFound('Photo');
    await this.prisma.db.gymImage.delete({ where: { id } });
    await this.storage.remove(g.path);
    await this.audit.log({ action: 'page.photo_removed', entityType: 'Tenant', entityId: currentTenant().id, summary: 'Removed a photo from the gym page' });
    return this.get();
  }

  // ---------- Trainers ----------

  private async loadStaff(staffId: string) {
    const s = await this.prisma.db.staffMembership.findUnique({ where: { id: staffId }, include: { profile: true, user: { select: { fullName: true } } } });
    if (!s) throw notFound('Staff member');
    return s;
  }

  async updateTrainer(staffId: string, input: z.infer<typeof staffPageProfileSchema>) {
    const s = await this.loadStaff(staffId);
    const data = {
      ...(input.showOnPage !== undefined ? { showOnPage: input.showOnPage } : {}),
      ...(input.publicBio !== undefined ? { publicBio: input.publicBio ?? null } : {}),
      ...(input.specialties ? { specialties: input.specialties } : {}),
    };
    await this.prisma.db.staffProfile.upsert({
      where: { tenantId_staffMembershipId: { tenantId: currentTenant().id, staffMembershipId: s.id } },
      create: { tenantId: currentTenant().id, staffMembershipId: s.id, ...data },
      update: data,
    });
    await this.audit.log({ action: 'page.trainer_updated', entityType: 'StaffProfile', entityId: s.id, summary: `Updated ${s.user.fullName} on the gym page` });
    return this.get();
  }

  async trainerPhoto(staffId: string, file: Express.Multer.File | undefined) {
    const s = await this.loadStaff(staffId);
    const path = await this.storage.saveImage(currentTenant().id, file, 'avatar');
    await this.prisma.db.staffProfile.upsert({
      where: { tenantId_staffMembershipId: { tenantId: currentTenant().id, staffMembershipId: s.id } },
      create: { tenantId: currentTenant().id, staffMembershipId: s.id, photoPath: path },
      update: { photoPath: path },
    });
    await this.storage.remove(s.profile?.photoPath);
    return this.get();
  }

  async removeTrainerPhoto(staffId: string) {
    const s = await this.loadStaff(staffId);
    if (s.profile?.photoPath) {
      await this.prisma.db.staffProfile.update({ where: { id: s.profile.id }, data: { photoPath: null } });
      await this.storage.remove(s.profile.photoPath);
    }
    return this.get();
  }

  // ---------- Posts ----------

  /** A post for a card: no content (excerpt only). */
  presentPostSummary(p: GymPost, image: (path: string) => string) {
    return {
      id: p.id,
      title: p.title,
      excerpt: richTextExcerpt(p.content),
      cover: p.coverPath ? { name: fileName(p.coverPath), url: image(p.coverPath) } : null,
      visibility: p.visibility as PostVisibility,
      pinned: p.pinned,
      publishAt: p.publishAt,
      expiresAt: p.expiresAt,
      status: postStatus(p),
      /** Why GymPin took it down (status HIDDEN). */
      hiddenReason: p.hiddenReason,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }

  /** The whole post (article page, editor). Images in the content get a src for this reader. */
  presentPost(p: GymPost, image: (path: string) => string) {
    const inline = new Map(p.inlineImagePaths.map((path) => [fileName(path), path]));
    return {
      ...this.presentPostSummary(p, image),
      content: renderRichText(p.content, (name) => {
        const path = inline.get(name);
        return path ? image(path) : null;
      }),
      /** The content as plain text (line breaks kept), for apps that do not show HTML. */
      text: richTextToPlain(p.content),
      images: p.imagePaths.map((path) => ({ name: fileName(path), url: image(path) })),
    };
  }

  private staffPost = (p: GymPost) => this.presentPost(p, (path) => this.staffUrl(path)!);

  async listPosts(q: z.infer<typeof gymPostListQuerySchema>) {
    const rows = await this.prisma.db.gymPost.findMany({
      orderBy: [{ pinned: 'desc' }, { publishAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
      take: 200,
    });
    const items = rows.map((p) => this.presentPostSummary(p, (path) => this.staffUrl(path)!)).filter((p) => q.status === 'all' || p.status.toLowerCase() === q.status);
    return { items, total: items.length };
  }

  private async loadPost(id: string) {
    const p = await this.prisma.db.gymPost.findUnique({ where: { id } });
    if (!p) throw notFound('Post');
    return p;
  }

  async getPost(id: string) {
    return this.staffPost(await this.loadPost(id));
  }

  async createPost(input: z.infer<typeof gymPostSchema>) {
    const p = await this.prisma.db.gymPost.create({
      data: {
        tenantId: currentTenant().id,
        title: input.title,
        // A new post has no uploaded images yet (upload them after creating it).
        content: keepRichTextImages(input.content, new Set()),
        visibility: input.visibility,
        pinned: input.pinned,
        publishAt: input.publishAt ? new Date(input.publishAt) : null,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        authorId: ctx().userId ?? null,
      },
    });
    await this.audit.log({ action: 'page.post_created', entityType: 'GymPost', entityId: p.id, summary: `${p.publishAt ? 'Posted' : 'Drafted'} "${p.title}"` });
    return this.staffPost(p);
  }

  async updatePost(id: string, input: z.infer<typeof updateGymPostSchema>) {
    const p = await this.loadPost(id);
    const given = input.content ?? (input.body !== undefined ? plainToRichText(input.body) : undefined);
    // Only this post's uploaded images stay; the ones the new content no longer uses are deleted.
    const uploaded = new Set(p.inlineImagePaths.map(fileName));
    const content = given === undefined ? undefined : keepRichTextImages(given, uploaded);
    const used = new Set(content === undefined ? [] : richTextImages(content));
    const dropped = content === undefined ? [] : p.inlineImagePaths.filter((path) => !used.has(fileName(path)));
    const publishAt = input.publishAt !== undefined ? (input.publishAt ? new Date(input.publishAt) : null) : p.publishAt;
    const expiresAt = input.expiresAt !== undefined ? (input.expiresAt ? new Date(input.expiresAt) : null) : p.expiresAt;
    if (publishAt && expiresAt && expiresAt <= publishAt)
      throw new AppError('VALIDATION_FAILED', 'The end must be after it is published', 400, { fieldErrors: { expiresAt: 'Before publishing' } });
    const u = await this.prisma.db.gymPost.update({
      where: { id },
      data: {
        ...(input.title ? { title: input.title } : {}),
        ...(content !== undefined ? { content, inlineImagePaths: p.inlineImagePaths.filter((path) => used.has(fileName(path))) } : {}),
        ...(input.visibility ? { visibility: input.visibility } : {}),
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        publishAt,
        expiresAt,
      },
    });
    for (const path of dropped) await this.storage.remove(path);
    await this.audit.log({ action: 'page.post_updated', entityType: 'GymPost', entityId: id, summary: `Updated the post "${u.title}"` });
    return this.staffPost(u);
  }

  async deletePost(id: string) {
    const p = await this.loadPost(id);
    await this.prisma.db.gymPost.delete({ where: { id } });
    for (const path of [...p.imagePaths, ...p.inlineImagePaths, p.coverPath]) await this.storage.remove(path);
    await this.audit.log({ action: 'page.post_deleted', entityType: 'GymPost', entityId: id, summary: `Deleted the post "${p.title}"` });
    return { id, deleted: true as const };
  }

  async addPostImage(id: string, file: Express.Multer.File | undefined) {
    const p = await this.loadPost(id);
    if (p.imagePaths.length >= MAX_POST_IMAGES) throw new AppError('TOO_MANY_IMAGES', `A post holds ${MAX_POST_IMAGES} photos`, HttpStatus.CONFLICT);
    const path = await this.storage.saveImage(currentTenant().id, file, 'photo');
    const u = await this.prisma.db.gymPost.update({ where: { id }, data: { imagePaths: { push: path } } });
    return this.staffPost(u);
  }

  /**
   * A photo to place inside the content. Returns its name (for <img data-image>) and a link to show
   * in the editor now; it stays only if the next saved content uses it.
   */
  async addInlineImage(id: string, file: Express.Multer.File | undefined) {
    const p = await this.loadPost(id);
    if (p.inlineImagePaths.length >= RICH_TEXT_MAX_IMAGES) {
      throw new AppError('TOO_MANY_IMAGES', `An article holds ${RICH_TEXT_MAX_IMAGES} photos in its text — remove some first`, HttpStatus.CONFLICT);
    }
    const path = await this.storage.saveImage(currentTenant().id, file, 'photo');
    await this.prisma.db.gymPost.update({ where: { id }, data: { inlineImagePaths: { push: path } } });
    return { name: fileName(path), url: this.staffUrl(path)! };
  }

  /** The article's cover (replaces the old one). */
  async setPostCover(id: string, file: Express.Multer.File | undefined) {
    const p = await this.loadPost(id);
    const path = await this.storage.saveImage(currentTenant().id, file, 'cover');
    const u = await this.prisma.db.gymPost.update({ where: { id }, data: { coverPath: path } });
    await this.storage.remove(p.coverPath);
    return this.staffPost(u);
  }

  async removePostCover(id: string) {
    const p = await this.loadPost(id);
    if (!p.coverPath) return this.staffPost(p);
    const u = await this.prisma.db.gymPost.update({ where: { id }, data: { coverPath: null } });
    await this.storage.remove(p.coverPath);
    return this.staffPost(u);
  }

  async removePostImage(id: string, name: string) {
    const p = await this.loadPost(id);
    const path = p.imagePaths.find((x) => fileName(x) === name);
    if (!path) throw notFound('Photo');
    const u = await this.prisma.db.gymPost.update({ where: { id }, data: { imagePaths: p.imagePaths.filter((x) => x !== path) } });
    await this.storage.remove(path);
    return this.staffPost(u);
  }

  // ---------- Member page ----------

  /** Public and members-only posts for a member (their gym context), as cards. */
  async memberPosts() {
    const rows = await this.prisma.db.gymPost.findMany({
      where: liveWhere(currentTenant().id, ['PUBLIC', 'MEMBERS']),
      orderBy: [{ pinned: 'desc' }, { publishAt: 'desc' }],
      take: 30,
    });
    return rows.map((p) => this.presentPostSummary(p, signedMediaUrl));
  }

  /** One post for a member: public or members-only, while it is live. */
  async memberPost(id: string) {
    const p = await this.prisma.db.gymPost.findFirst({ where: { ...liveWhere(currentTenant().id, ['PUBLIC', 'MEMBERS']), id } });
    if (!p) throw notFound('Post');
    return this.presentPost(p, signedMediaUrl);
  }

  // ---------- Public timetable (next 7 days) ----------

  async publicTimetable(tenantId: string, timezone: string, today: string) {
    const sessions = await this.prisma.system.classSession.findMany({
      where: { tenantId, status: 'SCHEDULED', class: { status: 'ACTIVE' }, startsAt: { gte: new Date(), lt: zonedDayStart(addDays(today, 7), timezone) } },
      orderBy: { startsAt: 'asc' },
      take: 100,
      include: {
        class: { select: { name: true, color: true } },
        branch: { select: { name: true } },
        bookings: { where: { status: { in: ['BOOKED', 'ATTENDED'] } }, select: { id: true } },
      },
    });
    const trainerIds = [...new Set(sessions.map((s) => s.trainerId).filter((x): x is string => !!x))];
    const trainers = trainerIds.length
      ? await this.prisma.system.staffMembership.findMany({ where: { id: { in: trainerIds } }, select: { id: true, user: { select: { fullName: true } } } })
      : [];
    const names = new Map(trainers.map((t) => [t.id, t.user.fullName]));
    return sessions.map((s) => ({
      className: s.class.name,
      color: s.class.color,
      startsAt: s.startsAt,
      endsAt: s.endsAt,
      trainerName: s.trainerId ? (names.get(s.trainerId) ?? null) : null,
      branchName: s.branch?.name ?? null,
      /** null = no limit. */
      spotsLeft: s.capacity == null ? null : Math.max(0, s.capacity - s.bookings.length),
    }));
  }
}
