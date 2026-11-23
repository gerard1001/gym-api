import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import {
  cancelEventSignupSchema,
  contactSchema,
  eventSignupSchema,
  publicActivitiesQuerySchema,
  publicAreasQuerySchema,
  publicPricesQuerySchema,
  publicUpcomingClassesQuerySchema,
  publicGymsQuerySchema, reportListingSchema, reportPostSchema, todayInTimezone } from '../shared';
import { openStatus } from './open-status';
import { cheapestByKind } from './price-kinds';
import { promotionState } from '../discounts/promotions.service';
import { discountLabel } from '../discounts/pricing';
import { fromDbDate } from '../common/db-dates';
import { amenitiesMatching, boundingBox, coords, distanceKm, hoursInclude, listed, LISTED_SQL, SLUG_RE, weekOf } from './directory-helpers';
import { Public } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { FILE_NAME_RE, fileStem, StorageService } from '../files/storage.service';
import { verifyMediaSignature } from '../files/signed-media';
import sharp from 'sharp';
import { liveWhere } from '../page/page.service';
import { GymEventsService } from '../gym-events/gym-events.service';
import { PublicDirectoryService } from './directory.service';
import { GymDetailService, PUBLIC_MEDIA } from './gym-detail.service';

/**
 * Public, unauthenticated endpoints for the marketing site and gym directory.
 * Only gyms that are ACTIVE, opted in (`isListed`) and approved by GymPin (not taken down) are
 * ever exposed (`listed`), and only their public profile fields + active plans — never members,
 * payments or staff.
 * Uses the unscoped client with explicit filters (there is no tenant session here).
 */
@Controller('public')
@Public()
export class PublicController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly events: GymEventsService,
    private readonly directory: PublicDirectoryService,
    private readonly detail: GymDetailService,
  ) {}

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
    return PUBLIC_MEDIA.image(slug, path);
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
    // Activities are free tags: matched case-insensitively in SQL (Prisma's `has` is exact).
    const byActivity = q.q
      ? (await this.prisma.system.$queryRaw<{ id: string }[]>`SELECT id FROM tenants WHERE ${LISTED_SQL} AND EXISTS (SELECT 1 FROM unnest(activities) a WHERE a ILIKE ${`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`})`).map((r) => r.id)
      : [];
    const amenities = q.q ? amenitiesMatching(q.q) : [];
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
              { sector: { contains: q.q, mode: 'insensitive' } },
              ...(byActivity.length ? [{ id: { in: byActivity } }] : []),
              ...(amenities.length ? [{ amenities: { hasSome: amenities } }] : []),
            ],
          }
        : {}),
    };
    const include = {
      plans: { where: { status: 'ACTIVE' as const, isPublic: true }, select: { price: true, priceOptions: { where: { status: 'ACTIVE' as const } } } },
      // The main branch (oldest active) says whether the gym is open now.
      branches: { where: { status: 'ACTIVE' as const }, orderBy: { createdAt: 'asc' as const }, take: 1, include: hoursInclude() },
      // The card photo when there is no cover: the first gallery photo.
      galleryImages: { orderBy: [{ sortOrder: 'asc' as const }, { createdAt: 'asc' as const }], take: 1, select: { path: true } },
    } satisfies Prisma.TenantInclude;
    const now = new Date();
    const toItem = (t: Prisma.TenantGetPayload<{ include: typeof include }>, distance: number | null) => {
      const main = t.branches[0];
      const cheapest = t.showPricesPublicly ? cheapestByKind(t.plans.flatMap((p) => p.priceOptions)) : {};
      return {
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
      logoUrl: t.logoPath ? PUBLIC_MEDIA.logo(t.slug, t.logoPath) : null,
      coverUrl: (() => {
        const path = t.coverImagePath ?? t.galleryImages[0]?.path;
        return path ? this.imageUrl(t.slug, path) : null;
      })(),
      planCount: t.plans.length,
      priceFrom: t.showPricesPublicly && t.plans.length ? Math.min(...t.plans.map((p) => p.price)) : null,
      cheapestDayPass: cheapest.dayPass ?? null,
      cheapestMonthly: cheapest.monthly ?? null,
      ...(main ? openStatus(now, t.timezone, weekOf(main.hours), main.closures) : { openNow: null, closesAt: null, opensAt: null, opensOn: null }),
      };
    };

    if (q.near) {
      // The box keeps this small; exact distance, radius and order are done here.
      const near = q.near;
      const rows = await this.prisma.system.tenant.findMany({ where, include });
      const hits: { t: (typeof rows)[number]; d: number | null }[] = rows
        .map((t) => ({ t, d: distanceKm(near, { lat: Number(t.latitude), lng: Number(t.longitude) }) }))
        .filter((x) => x.d <= q.radiusKm)
        .sort((a, b) => a.d - b.d || a.t.name.localeCompare(b.t.name));
      if (q.includeUnlocated) {
        // Same filters, minus the box: gyms with no location yet, by name, after the located ones.
        const { latitude: _lat, longitude: _lng, ...rest } = where;
        const unlocated = await this.prisma.system.tenant.findMany({ where: { ...rest, AND: [{ OR: [{ latitude: null }, { longitude: null }] }] }, orderBy: { name: 'asc' }, include });
        hits.push(...unlocated.map((t) => ({ t, d: null })));
      }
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

  /** Neighbourhoods with listed gyms (for area tabs): nearest first with `near`, else most gyms first. */
  @Get('areas')
  areas(@Query(new ZodPipe(publicAreasQuerySchema)) q: z.infer<typeof publicAreasQuerySchema>) {
    return this.directory.areas(q);
  }

  /** Classes starting in the next few hours at listed gyms (within `radiusKm` with `near`). */
  @Get('classes/upcoming')
  upcomingClasses(@Query(new ZodPipe(publicUpcomingClassesQuerySchema)) q: z.infer<typeof publicUpcomingClassesQuerySchema>) {
    return this.directory.upcomingClasses(q);
  }

  /** How many listed gyms offer each activity and amenity. */
  @Get('activities')
  activities(@Query(new ZodPipe(publicActivitiesQuerySchema)) q: z.infer<typeof publicActivitiesQuerySchema>) {
    return this.directory.activities(q);
  }

  /** Prices compared across listed gyms that show them (day pass, monthly, 3 months, year). */
  @Get('prices')
  prices(@Query(new ZodPipe(publicPricesQuerySchema)) q: z.infer<typeof publicPricesQuerySchema>) {
    return this.directory.prices(q);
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
    const gym = canonical ? await this.detail.detail({ ...listed, slug: canonical }) : null;
    if (!gym) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Gym not found' });
    return gym;
  }

  /**
   * Anyone can report a gym (fake, closed for good, wrong information…); platform admins review.
   * One open report per visitor (IP) and gym a day counts; repeats are accepted but not stored.
   */
  @Post('gyms/:slug/report')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async reportGym(@Param('slug') slug: string, @Body(new ZodPipe(reportListingSchema)) body: z.infer<typeof reportListingSchema>, @Req() req: Request) {
    const t = await this.listedGym(slug);
    const ip = req.ip ?? null;
    const recent = ip
      ? await this.prisma.system.gymListingReport.findFirst({ where: { tenantId: t.id, ip, resolvedAt: null, createdAt: { gt: new Date(Date.now() - 86_400_000) } }, select: { id: true } })
      : null;
    if (!recent) await this.prisma.system.gymListingReport.create({ data: { tenantId: t.id, reason: body.reason, details: body.details, contact: body.contact, ip } });
    return { ok: true as const };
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

  /** The gym's current logo. `v` (the file name, in the links this API hands out) only sets caching. */
  @Get('gyms/:slug/logo')
  async logo(@Param('slug') slug: string, @Query('v') v: unknown, @Res() res: Response) {
    const canonical = await this.canonicalSlug(slug);
    if (!canonical) throw new NotFoundException();
    const t = await this.prisma.system.tenant.findFirst({ where: { ...listed, slug: canonical }, select: { logoPath: true } });
    if (!t?.logoPath) throw new NotFoundException();
    const [tenantId, name] = t.logoPath.split('/');
    const buf = await this.storage.read(tenantId, name);
    if (!buf) throw new NotFoundException();
    const ext = name.split('.').pop();
    res.setHeader('Content-Type', ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg');
    // A link naming the current file never shows anything else (a new logo gets a new link): cache it
    // for good. Links without `v`, or naming a replaced file, show whatever is current: an hour.
    res.setHeader('Cache-Control', v === fileStem(t.logoPath) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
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
    return { items: rows.map((p) => this.detail.postCard(t.slug, p)), total, page, pageSize };
  }

  /** One public post (for share links). */
  @Get('gyms/:slug/posts/:id')
  async post(@Param('slug') slug: string, @Param('id', ParseUUIDPipe) id: string) {
    const t = await this.listedGym(slug);
    const p = await this.prisma.system.gymPost.findFirst({ where: { ...liveWhere(t.id, ['PUBLIC']), id } });
    if (!p) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Post not found' });
    return this.detail.post(t.slug, p);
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
    return this.detail.upcomingEvents(await this.listedGym(slug), 50);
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
