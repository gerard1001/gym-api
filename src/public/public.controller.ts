import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { cancelEventSignupSchema, contactSchema, eventSignupSchema, publicGymsQuerySchema, reportPostSchema, todayInTimezone, type GymAmenity } from '../shared';
import { promotionState } from '../discounts/promotions.service';
import { discountLabel } from '../discounts/pricing';
import { fromDbDate } from '../common/db-dates';
import { decimalToNumber } from '../common/db-values';
import { Public } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { FILE_NAME_RE, StorageService } from '../files/storage.service';
import { verifyMediaSignature } from '../files/signed-media';
import sharp from 'sharp';
import { liveWhere, PageService, type SocialLinks } from '../page/page.service';
import { GymEventsService } from '../gym-events/gym-events.service';

/**
 * Public, unauthenticated endpoints for the marketing site and gym directory.
 * Only gyms that are ACTIVE and opted in (`isListed`) are ever exposed, and only their
 * public profile fields + active plans — never members, payments or staff.
 * Uses the unscoped client with explicit filters (there is no tenant session here).
 */
const listed: Prisma.TenantWhereInput = { isListed: true, status: 'ACTIVE' };
const SLUG_RE = /^[a-z0-9-]{1,80}$/;

const EARTH_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in km (Haversine). */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Box around a point that contains every point within `km` (pre-filter before Haversine). */
function boundingBox(p: { lat: number; lng: number }, km: number) {
  const dLat = (km / EARTH_KM) * (180 / Math.PI);
  const dLng = dLat / Math.max(Math.cos(rad(p.lat)), 0.01);
  return { minLat: p.lat - dLat, maxLat: p.lat + dLat, minLng: p.lng - dLng, maxLng: p.lng + dLng };
}

const coords = (t: { latitude: Prisma.Decimal | null; longitude: Prisma.Decimal | null }): { latitude: number | null; longitude: number | null } => {
  const lat = decimalToNumber(t.latitude);
  const lng = decimalToNumber(t.longitude);
  return lat != null && lng != null ? { latitude: lat, longitude: lng } : { latitude: null, longitude: null };
};

@Controller('public')
@Public()
export class PublicController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly page: PageService,
    private readonly events: GymEventsService,
  ) {}

  /** Published public events of a gym that have not ended, soonest first. */
  private async upcomingEvents(t: { id: string; slug: string }, take: number) {
    const rows = await this.prisma.system.gymEvent.findMany({
      where: { tenantId: t.id, status: 'PUBLISHED', visibility: 'PUBLIC', endsAt: { gt: new Date() } },
      orderBy: { startsAt: 'asc' },
      take,
      include: { branch: { select: { name: true } } },
    });
    const seats = await this.events.seats(rows.map((r) => r.id));
    return rows.map((e) => this.events.presentPublic(e, seats.get(e.id)!, (path) => this.imageUrl(t.slug, path)));
  }

  /** The gym's current address for `slug`: itself, or the new one when `slug` is an earlier address. */
  private async canonicalSlug(slug: string): Promise<string | null> {
    if (!SLUG_RE.test(slug)) return null;
    const alias = await this.prisma.system.tenantSlugAlias.findUnique({ where: { slug }, select: { tenant: { select: { slug: true } } } });
    return alias?.tenant.slug ?? slug;
  }

  /** A listed gym by slug (or an earlier address of it), or 404. */
  private async listedGym(slug: string) {
    const canonical = await this.canonicalSlug(slug);
    const t = canonical ? await this.prisma.system.tenant.findFirst({ where: { ...listed, slug: canonical } }) : null;
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Gym not found' });
    return t;
  }

  private imageUrl(slug: string, path: string) {
    return `/api/public/gyms/${slug}/images/${path.split('/')[1]}`;
  }

  private publicPost(slug: string, p: Parameters<PageService['presentPost']>[0]) {
    const { hiddenReason: _h, status: _s, updatedAt: _u, ...rest } = this.page.presentPost(p, (path) => this.imageUrl(slug, path));
    return rest;
  }

  private publicPostCard(slug: string, p: Parameters<PageService['presentPost']>[0]) {
    const { hiddenReason: _h, status: _s, updatedAt: _u, ...rest } = this.page.presentPostSummary(p, (path) => this.imageUrl(slug, path));
    return rest;
  }

  private async sendImage(res: Response, tenantId: string, name: string, cache: string) {
    const buf = await this.storage.read(tenantId, name);
    if (!buf) throw new NotFoundException();
    const ext = name.split('.').pop();
    res.setHeader('Content-Type', ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg');
    res.setHeader('Cache-Control', cache);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  }

  /**
   * Listed gyms. With `near=lat,lng` only gyms that have a location within `radiusKm` are returned,
   * nearest first, each with `distanceKm`; otherwise all matches by name.
   */
  @Get('gyms')
  async gyms(@Query(new ZodPipe(publicGymsQuerySchema)) q: z.infer<typeof publicGymsQuerySchema>) {
    const box = q.near ? boundingBox(q.near, q.radiusKm) : null;
    const where: Prisma.TenantWhereInput = {
      ...listed,
      ...(q.city ? { city: { equals: q.city, mode: 'insensitive' } } : {}),
      ...(box ? { latitude: { gte: box.minLat, lte: box.maxLat }, longitude: { gte: box.minLng, lte: box.maxLng } } : {}),
      ...(q.q
        ? {
            OR: [
              { name: { contains: q.q, mode: 'insensitive' } },
              { tagline: { contains: q.q, mode: 'insensitive' } },
              { address: { contains: q.q, mode: 'insensitive' } },
              { city: { contains: q.q, mode: 'insensitive' } },
              { district: { contains: q.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const include = { plans: { where: { status: 'ACTIVE' as const, isPublic: true }, select: { price: true } } };
    const toItem = (t: Prisma.TenantGetPayload<{ include: typeof include }>, distance: number | null) => ({
      slug: t.slug,
      name: t.name,
      tagline: t.tagline,
      city: t.city,
      district: t.district,
      sector: t.sector,
      address: t.address,
      ...coords(t),
      distanceKm: distance == null ? null : Math.round(distance * 10) / 10,
      currency: t.currency,
      logoUrl: t.logoPath ? `/api/public/gyms/${t.slug}/logo` : null,
      planCount: t.plans.length,
      priceFrom: t.showPricesPublicly && t.plans.length ? Math.min(...t.plans.map((p) => p.price)) : null,
    });

    if (q.near) {
      // The box keeps this small; exact distance, radius and order are done here.
      const near = q.near;
      const rows = await this.prisma.system.tenant.findMany({ where, include });
      const hits = rows
        .map((t) => ({ t, d: distanceKm(near, { lat: Number(t.latitude), lng: Number(t.longitude) }) }))
        .filter((x) => x.d <= q.radiusKm)
        .sort((a, b) => a.d - b.d || a.t.name.localeCompare(b.t.name));
      const start = (q.page - 1) * q.pageSize;
      return {
        items: hits.slice(start, start + q.pageSize).map((x) => toItem(x.t, x.d)),
        total: hits.length,
        page: q.page,
        pageSize: q.pageSize,
      };
    }

    const [rows, total] = await Promise.all([
      this.prisma.system.tenant.findMany({ where, orderBy: { name: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include }),
      this.prisma.system.tenant.count({ where }),
    ]);
    return { items: rows.map((t) => toItem(t, null)), total, page: q.page, pageSize: q.pageSize };
  }

  @Get('cities')
  async cities() {
    const rows = await this.prisma.system.tenant.groupBy({
      by: ['city'],
      where: { ...listed, city: { not: null } },
      _count: { _all: true },
      orderBy: { city: 'asc' },
    });
    return rows.filter((r) => r.city).map((r) => ({ city: r.city!, gyms: r._count._all }));
  }

  @Get('stats')
  async stats() {
    const [gyms, cities] = await Promise.all([
      this.prisma.system.tenant.count({ where: listed }),
      this.prisma.system.tenant.groupBy({ by: ['city'], where: { ...listed, city: { not: null } } }),
    ]);
    return { listedGyms: gyms, cities: cities.length };
  }

  @Get('gyms/:slug')
  async gym(@Param('slug') slug: string) {
    // An earlier address answers with the gym (its current `slug` tells the page to switch URL).
    const canonical = await this.canonicalSlug(slug);
    const t = canonical
      ? await this.prisma.system.tenant.findFirst({
          where: { ...listed, slug: canonical },
          include: {
            branches: {
              where: { status: 'ACTIVE' },
              orderBy: [{ createdAt: 'asc' }],
              select: { id: true, name: true, address: true, phone: true, district: true, latitude: true, longitude: true },
            },
            plans: {
              where: { status: 'ACTIVE', isPublic: true },
              orderBy: { price: 'asc' },
              include: { priceOptions: { where: { status: 'ACTIVE' }, orderBy: [{ sortOrder: 'asc' }, { basePrice: 'asc' }] } },
            },
            galleryImages: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
            staff: { where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, include: { user: { select: { fullName: true } }, profile: true } },
          },
        })
      : null;
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Gym not found' });
    const live = liveWhere(t.id, ['PUBLIC']);
    const [posts, postsTotal] = await Promise.all([
      this.prisma.system.gymPost.findMany({ where: live, orderBy: [{ pinned: 'desc' }, { publishAt: 'desc' }], take: 3 }),
      this.prisma.system.gymPost.count({ where: live }),
    ]);
    return {
      slug: t.slug,
      name: t.name,
      tagline: t.tagline,
      description: t.description,
      city: t.city,
      district: t.district,
      sector: t.sector,
      address: t.address,
      ...coords(t),
      branches: t.branches.map((b) => ({ id: b.id, name: b.name, address: b.address, phone: b.phone, district: b.district, ...coords(b) })),
      phone: t.phone,
      email: t.email,
      openingHours: t.openingHours,
      currency: t.currency,
      logoUrl: t.logoPath ? `/api/public/gyms/${t.slug}/logo` : null,
      coverUrl: t.coverImagePath ? this.imageUrl(t.slug, t.coverImagePath) : null,
      brandColor: t.brandColor,
      amenities: t.amenities as GymAmenity[],
      activities: t.activities,
      socialLinks: (t.socialLinks as SocialLinks | null) ?? {},
      gallery: t.galleryImages.map((g) => ({ url: this.imageUrl(t.slug, g.path), caption: g.caption })),
      trainers: t.staff
        .filter((s) => s.profile?.showOnPage)
        .map((s) => ({
          name: s.user.fullName,
          jobTitle: s.profile!.jobTitle,
          bio: s.profile!.publicBio,
          specialties: s.profile!.specialties,
          photoUrl: s.profile!.photoPath ? this.imageUrl(t.slug, s.profile!.photoPath) : null,
        })),
      /** Classes in the next 7 days (gym time). */
      timetable: await this.page.publicTimetable(t.id, t.timezone, todayInTimezone(t.timezone)),
      /** Latest public posts (pinned first); more via /public/gyms/:slug/posts. */
      posts: posts.map((p) => this.publicPostCard(t.slug, p)),
      postsTotal,
      /** Next 3 events (more via /public/gyms/:slug/events). */
      events: await this.upcomingEvents(t, 3),
      plans: t.showPricesPublicly
        ? t.plans.map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description,
            price: p.price,
            durationValue: p.durationValue,
            durationUnit: p.durationUnit,
            benefits: p.benefits,
            restrictions: p.restrictions,
            options: p.priceOptions.map((o) => ({
              id: o.id,
              label: o.label,
              pricingKind: o.pricingKind,
              durationValue: o.durationValue,
              durationUnit: o.durationUnit,
              visitLimit: o.visitLimit,
              validityDays: o.validityDays,
              price: o.salePrice ?? o.basePrice,
              basePrice: o.basePrice,
              onSale: o.salePrice != null && o.salePrice < o.basePrice,
              isDefault: o.isDefault,
            })),
          }))
        : [],
      showPrices: t.showPricesPublicly,
    };
  }

  /** Public promotions running today at a listed gym (name, offer, code, end date). */
  @Get('gyms/:slug/promotions')
  async promotions(@Param('slug') slug: string) {
    const t = await this.listedGym(slug);
    const today = todayInTimezone(t.timezone);
    const rows = await this.prisma.system.promotion.findMany({
      where: { tenantId: t.id, isPublic: true, status: 'ACTIVE', discount: { status: 'ACTIVE' } },
      include: { discount: { include: { plans: { include: { plan: { select: { name: true, isPublic: true, status: true } } } } } } },
      orderBy: { validUntil: { sort: 'asc', nulls: 'last' } },
    });
    return rows
      .filter((p) => promotionState(p, today) === 'ACTIVE')
      .map((p) => ({
        name: p.name,
        description: p.description,
        offer: discountLabel(p.discount, t.currency),
        code: p.code,
        audience: p.audience,
        validUntil: fromDbDate(p.validUntil),
        plans: p.discount.plans.filter((x) => x.plan.isPublic && x.plan.status === 'ACTIVE').map((x) => x.plan.name),
      }));
  }

  @Get('gyms/:slug/logo')
  async logo(@Param('slug') slug: string, @Res() res: Response) {
    const canonical = await this.canonicalSlug(slug);
    if (!canonical) throw new NotFoundException();
    const t = await this.prisma.system.tenant.findFirst({ where: { ...listed, slug: canonical }, select: { logoPath: true } });
    if (!t?.logoPath) throw new NotFoundException();
    const [tenantId, name] = t.logoPath.split('/');
    const buf = await this.storage.read(tenantId, name);
    if (!buf) throw new NotFoundException();
    const ext = name.split('.').pop();
    res.setHeader('Content-Type', ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  }

  /** Public posts of a listed gym, pinned first then newest. */
  @Get('gyms/:slug/posts')
  async posts(@Param('slug') slug: string, @Query('page') pageQ?: string) {
    const t = await this.listedGym(slug);
    const page = Math.max(1, Math.min(100, Number(pageQ) || 1));
    const pageSize = 10;
    const where = liveWhere(t.id, ['PUBLIC']);
    const [rows, total] = await Promise.all([
      this.prisma.system.gymPost.findMany({ where, orderBy: [{ pinned: 'desc' }, { publishAt: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.system.gymPost.count({ where }),
    ]);
    return { items: rows.map((p) => this.publicPostCard(t.slug, p)), total, page, pageSize };
  }

  /** One public post (for share links). */
  @Get('gyms/:slug/posts/:id')
  async post(@Param('slug') slug: string, @Param('id', ParseUUIDPipe) id: string) {
    const t = await this.listedGym(slug);
    const p = await this.prisma.system.gymPost.findFirst({ where: { ...liveWhere(t.id, ['PUBLIC']), id } });
    if (!p) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Post not found' });
    return this.publicPost(t.slug, p);
  }

  /** Anyone can report a post (platform admins review). */
  @Post('gyms/:slug/posts/:id/report')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async report(@Param('slug') slug: string, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reportPostSchema)) body: z.infer<typeof reportPostSchema>, @Req() req: Request) {
    const t = await this.listedGym(slug);
    const p = await this.prisma.system.gymPost.findFirst({ where: { ...liveWhere(t.id, ['PUBLIC']), id }, select: { id: true } });
    if (!p) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Post not found' });
    await this.prisma.system.gymPostReport.create({ data: { tenantId: t.id, postId: p.id, reason: body.reason, ip: req.ip ?? null } });
    return { ok: true };
  }

  /** A photo the gym has published (cover, gallery, public post, trainer); nothing else is served. */
  @Get('gyms/:slug/images/:name')
  async image(@Param('slug') slug: string, @Param('name') name: string, @Res() res: Response) {
    if (!FILE_NAME_RE.test(name)) throw new NotFoundException();
    const t = await this.listedGym(slug);
    const path = `${t.id}/${name}`;
    const published =
      t.coverImagePath === path ||
      t.logoPath === path ||
      !!(await this.prisma.system.gymImage.findFirst({ where: { tenantId: t.id, path }, select: { id: true } })) ||
      !!(await this.prisma.system.gymPost.findFirst({ where: { ...liveWhere(t.id, ['PUBLIC']), AND: [{ OR: [{ imagePaths: { has: path } }, { inlineImagePaths: { has: path } }, { coverPath: path }] }] }, select: { id: true } })) ||
      !!(await this.prisma.system.staffProfile.findFirst({ where: { tenantId: t.id, photoPath: path, showOnPage: true, staffMembership: { status: 'ACTIVE' } }, select: { id: true } })) ||
      !!(await this.prisma.system.gymEvent.findFirst({ where: { tenantId: t.id, coverPath: path, status: { in: ['PUBLISHED', 'CANCELLED'] }, visibility: 'PUBLIC' }, select: { id: true } }));
    if (!published) throw new NotFoundException();
    await this.sendImage(res, t.id, name, 'public, max-age=86400');
  }

  /** Upcoming public events of a listed gym. */
  @Get('gyms/:slug/events')
  async gymEvents(@Param('slug') slug: string) {
    return this.upcomingEvents(await this.listedGym(slug), 50);
  }

  @Get('gyms/:slug/events/:id')
  async gymEvent(@Param('slug') slug: string, @Param('id', ParseUUIDPipe) id: string) {
    const t = await this.listedGym(slug);
    const e = await this.prisma.system.gymEvent.findFirst({ where: { id, tenantId: t.id, status: { in: ['PUBLISHED', 'CANCELLED'] }, visibility: 'PUBLIC' }, include: { branch: { select: { name: true } } } });
    if (!e) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Event not found' });
    const seats = await this.events.seats([id]);
    return { ...this.events.presentPublic(e, seats.get(id)!, (path) => this.imageUrl(t.slug, path)), cancelled: e.status === 'CANCELLED' };
  }

  /** A visitor signs up (a place, or the waitlist when full). They get an email with a cancel link. */
  @Post('gyms/:slug/events/:id/signups')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async signUp(@Param('slug') slug: string, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(eventSignupSchema)) body: z.infer<typeof eventSignupSchema>, @Req() req: Request) {
    const t = await this.listedGym(slug);
    const seats = async () => (await this.events.seats([id])).get(id)!;
    // The hidden "website" field is only filled in by bots: pretend it worked, store nothing.
    if (body.website) {
      const e = await this.prisma.system.gymEvent.findFirst({ where: { id, tenantId: t.id, status: 'PUBLISHED', visibility: 'PUBLIC' }, include: { branch: { select: { name: true } } } });
      if (!e) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Event not found' });
      return { status: 'CONFIRMED' as const, cancelUrl: null, event: this.events.presentPublic(e, await seats(), (path) => this.imageUrl(t.slug, path)) };
    }
    const r = await this.events.signUp(t.id, id, { name: body.name, phone: body.phone, email: body.email, guests: body.guests, note: body.note, language: body.language }, 'PUBLIC', { visibility: ['PUBLIC'], ip: req.ip ?? null });
    const e = await this.prisma.system.gymEvent.findUniqueOrThrow({ where: { id }, include: { branch: { select: { name: true } } } });
    return { status: r.signup.status as 'CONFIRMED' | 'WAITLISTED', cancelUrl: r.cancelUrl, event: this.events.presentPublic(e, await seats(), (path) => this.imageUrl(t.slug, path)) };
  }

  /** "I can't come": the private link from the sign-up email. */
  @Post('events/cancel')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  cancelSignup(@Body(new ZodPipe(cancelEventSignupSchema)) body: z.infer<typeof cancelEventSignupSchema>) {
    return this.events.cancelByToken(body.token);
  }

  /**
   * A gym's logo as PNG for emails (email apps such as Outlook cannot show WebP). Keyed by the
   * gym's id (not guessable), so it also works for gyms not listed in the directory.
   */
  @Get('brand/:tenantId/logo.png')
  async brandLogo(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Res() res: Response) {
    const t = await this.prisma.system.tenant.findFirst({ where: { id: tenantId, status: 'ACTIVE' }, select: { logoPath: true } });
    if (!t?.logoPath) throw new NotFoundException();
    const [owner, name] = t.logoPath.split('/');
    const buf = await this.storage.read(owner, name);
    if (!buf) throw new NotFoundException();
    const png = await sharp(buf).resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(png);
  }

  /** A short-lived signed image link (members-only post photos on the member page). */
  @Get('media/:tenantId/:name')
  async media(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('name') name: string, @Query('exp') exp: string, @Query('sig') sig: string, @Res() res: Response) {
    if (!FILE_NAME_RE.test(name) || !verifyMediaSignature(`${tenantId}/${name}`, exp, sig)) throw new NotFoundException();
    await this.sendImage(res, tenantId, name, 'private, max-age=3600');
  }

  @Post('contact')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async contact(@Body(new ZodPipe(contactSchema)) body: z.infer<typeof contactSchema>, @Req() req: Request) {
    await this.prisma.system.contactMessage.create({ data: { ...body, ip: req.ip ?? null } });
    return { ok: true };
  }
}
