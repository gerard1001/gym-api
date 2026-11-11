import { Body, Controller, Get, NotFoundException, Param, Post, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { contactSchema, publicGymsQuerySchema, todayInTimezone } from '../shared';
import { promotionState } from '../discounts/promotions.service';
import { discountLabel } from '../discounts/pricing';
import { fromDbDate } from '../common/db-dates';
import { decimalToNumber } from '../common/db-values';
import { Public } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../files/storage.service';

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
  ) {}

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
    const t = SLUG_RE.test(slug)
      ? await this.prisma.system.tenant.findFirst({
          where: { ...listed, slug },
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
          },
        })
      : null;
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Gym not found' });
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
    const t = SLUG_RE.test(slug) ? await this.prisma.system.tenant.findFirst({ where: { ...listed, slug } }) : null;
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Gym not found' });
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
    if (!SLUG_RE.test(slug)) throw new NotFoundException();
    const t = await this.prisma.system.tenant.findFirst({ where: { ...listed, slug }, select: { logoPath: true } });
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

  @Post('contact')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async contact(@Body(new ZodPipe(contactSchema)) body: z.infer<typeof contactSchema>, @Req() req: Request) {
    await this.prisma.system.contactMessage.create({ data: { ...body, ip: req.ip ?? null } });
    return { ok: true };
  }
}
