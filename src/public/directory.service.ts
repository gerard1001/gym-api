import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { GymAmenity, publicActivitiesQuerySchema, publicAreasQuerySchema, publicPricesQuerySchema, publicUpcomingClassesQuerySchema } from '../shared';
import { decimalToNumber } from '../common/db-values';
import { PrismaService } from '../prisma/prisma.service';
import { boundingBox, distanceKm, hoursInclude, listed, LISTED_SQL, weekOf } from './directory-helpers';
import { cheapestByKind, COMPARED_KINDS, type ComparedKind } from './price-kinds';

type Point = { lat: number; lng: number };
const round1 = (n: number) => Math.round(n * 10) / 10;
const point = (lat: Prisma.Decimal | null, lng: Prisma.Decimal | null): Point | null => {
  const a = decimalToNumber(lat);
  const b = decimalToNumber(lng);
  return a != null && b != null ? { lat: a, lng: b } : null;
};
/** Middle value (the mean of the two middle ones for an even count), rounded. */
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Up to 6 price bands with round edges ([from, to); the last has to = null: "and above"). */
export function priceBands(prices: number[]): { from: number; to: number | null; count: number }[] {
  if (!prices.length) return [];
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const raw = Math.max(1, (max - min) / 5);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((x) => x >= raw)!;
  const first = Math.floor(min / step) * step;
  const bands: { from: number; to: number | null; count: number }[] = [];
  for (let from = first; bands.length < 6 && from <= max; from += step) bands.push({ from, to: from + step, count: 0 });
  bands[bands.length - 1].to = null;
  for (const p of prices) {
    const i = bands.findIndex((b) => b.to == null || p < b.to);
    bands[i].count++;
  }
  return bands;
}

/**
 * The location-first public directory: areas, classes starting soon, what gyms offer, and prices
 * compared across gyms. Listed, active gyms only; prices only from gyms that show them.
 */
@Injectable()
export class PublicDirectoryService {
  constructor(private readonly prisma: PrismaService) {}

  private get db() {
    return this.prisma.system;
  }

  /** Listed gyms with this activity tag (case-insensitive), as an id filter. */
  private async withActivity(activity: string | undefined): Promise<Prisma.TenantWhereInput> {
    if (!activity) return {};
    const rows = await this.db.$queryRaw<
      { id: string }[]
    >`SELECT id FROM tenants WHERE ${LISTED_SQL} AND EXISTS (SELECT 1 FROM unnest(activities) a WHERE a ILIKE ${like(activity)})`;
    return { id: { in: rows.map((r) => r.id) } };
  }

  /** Where-filter for listed gyms in a city and (roughly) around a point; exact radius is applied after. */
  private gymWhere(q: { city?: string; near?: Point; radiusKm?: number }): Prisma.TenantWhereInput {
    const box = q.near && q.radiusKm ? boundingBox(q.near, q.radiusKm) : null;
    return {
      ...listed,
      ...(q.city ? { city: { equals: q.city, mode: 'insensitive' } } : {}),
      ...(box ? { latitude: { gte: box.minLat, lte: box.maxLat }, longitude: { gte: box.minLng, lte: box.maxLng } } : {}),
    };
  }

  /** Distance from the visitor (km, one decimal), or null; `inside` false when outside the radius. */
  private distance(q: { near?: Point; radiusKm?: number }, at: Point | null) {
    if (!q.near) return { km: null, inside: true };
    if (!at) return { km: null, inside: false };
    const d = distanceKm(q.near, at);
    return { km: round1(d), inside: q.radiusKm == null || d <= q.radiusKm };
  }

  // ---------- Areas ----------

  /** Neighbourhoods (sector, else district) with listed gyms: nearest first with `near`, else most gyms. */
  async areas(q: z.infer<typeof publicAreasQuerySchema>) {
    const gyms = await this.db.tenant.findMany({
      where: this.gymWhere({ city: q.city }),
      select: { city: true, district: true, sector: true, latitude: true, longitude: true },
    });
    const groups = new Map<string, { name: string; district: string | null; city: string | null; gymCount: number; points: Point[] }>();
    for (const g of gyms) {
      const name = (g.sector ?? g.district)?.trim();
      if (!name) continue;
      const key = [name, g.district ?? '', g.city ?? ''].join('|').toLowerCase();
      const area = groups.get(key) ?? { name, district: g.district, city: g.city, gymCount: 0, points: [] };
      area.gymCount++;
      const p = point(g.latitude, g.longitude);
      if (p) area.points.push(p);
      groups.set(key, area);
    }
    const areas = [...groups.values()].map(({ points, ...a }) => {
      const centre = points.length
        ? { lat: points.reduce((s, p) => s + p.lat, 0) / points.length, lng: points.reduce((s, p) => s + p.lng, 0) / points.length }
        : null;
      return {
        ...a,
        lat: centre ? Math.round(centre.lat * 1e6) / 1e6 : null,
        lng: centre ? Math.round(centre.lng * 1e6) / 1e6 : null,
        distanceKm: q.near && centre ? round1(distanceKm(q.near, centre)) : null,
      };
    });
    return areas.sort((a, b) =>
      q.near
        ? (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || a.name.localeCompare(b.name)
        : b.gymCount - a.gymCount || a.name.localeCompare(b.name),
    );
  }

  // ---------- Classes starting soon ----------

  /** Scheduled classes starting in the next `hours` at listed gyms, soonest first (within the radius with `near`). */
  async upcomingClasses(q: z.infer<typeof publicUpcomingClassesQuerySchema>) {
    const now = new Date();
    const sessions = await this.db.classSession.findMany({
      where: {
        status: 'SCHEDULED',
        class: { status: 'ACTIVE' },
        startsAt: { gte: now, lt: new Date(now.getTime() + q.hours * 3_600_000) },
        tenant: this.gymWhere({ city: q.city }),
      },
      orderBy: { startsAt: 'asc' },
      take: 500,
      include: {
        class: { select: { name: true } },
        branch: { select: { name: true, district: true, latitude: true, longitude: true } },
        tenant: { select: { slug: true, name: true, sector: true, district: true, latitude: true, longitude: true } },
        bookings: { where: { status: { in: ['BOOKED', 'ATTENDED'] } }, select: { id: true } },
      },
    });
    const out = [];
    for (const s of sessions) {
      // Where the class is: its branch when that has a location, else the gym.
      const at = point(s.branch?.latitude ?? null, s.branch?.longitude ?? null) ?? point(s.tenant.latitude, s.tenant.longitude);
      const d = this.distance(q, at);
      if (!d.inside) continue;
      const placesLeft = s.capacity == null ? null : Math.max(0, s.capacity - s.bookings.length);
      out.push({
        sessionId: s.id,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        name: s.class.name,
        gym: {
          slug: s.tenant.slug,
          name: s.tenant.name,
          area: s.branch?.district ?? s.tenant.sector ?? s.tenant.district ?? null,
          branchName: s.branch?.name ?? null,
        },
        distanceKm: d.km,
        placesLeft,
        isFull: placesLeft === 0,
      });
      if (out.length >= q.limit) break;
    }
    return out;
  }

  // ---------- What gyms offer ----------

  /** How many listed gyms offer each activity tag and amenity (most first). */
  async activities(q: z.infer<typeof publicActivitiesQuerySchema>) {
    const gyms = await this.db.tenant.findMany({ where: this.gymWhere(q), select: { activities: true, amenities: true, latitude: true, longitude: true } });
    // Tags are free text: "Yoga" and "yoga" are one, shown as the gym-most-used spelling.
    const tags = new Map<string, { spellings: Map<string, number>; count: number }>();
    const amenities = new Map<string, number>();
    for (const g of gyms) {
      if (!this.distance(q, point(g.latitude, g.longitude)).inside) continue;
      for (const tag of new Set(g.activities.map((a) => a.trim()).filter(Boolean))) {
        const k = tag.toLowerCase();
        const e = tags.get(k) ?? { spellings: new Map(), count: 0 };
        e.count++;
        e.spellings.set(tag, (e.spellings.get(tag) ?? 0) + 1);
        tags.set(k, e);
      }
      for (const a of new Set(g.amenities)) amenities.set(a, (amenities.get(a) ?? 0) + 1);
    }
    const byCount = (a: { key: string; count: number }, b: { key: string; count: number }) => b.count - a.count || a.key.localeCompare(b.key);
    return {
      activities: [...tags.values()].map((e) => ({ key: [...e.spellings].sort((a, b) => b[1] - a[1])[0][0], count: e.count })).sort(byCount),
      amenities: [...amenities].map(([key, count]) => ({ key: key as GymAmenity, count })).sort(byCount),
    };
  }

  // ---------- Prices compared ----------

  async prices(q: z.infer<typeof publicPricesQuerySchema>) {
    const gyms = await this.db.tenant.findMany({
      where: { ...this.gymWhere(q), ...(await this.withActivity(q.activity)) },
      select: {
        slug: true,
        name: true,
        sector: true,
        district: true,
        latitude: true,
        longitude: true,
        currency: true,
        showPricesPublicly: true,
        plans: { where: { status: 'ACTIVE', isPublic: true }, select: { priceOptions: { where: { status: 'ACTIVE' } } } },
        branches: { where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, take: 1, include: hoursInclude() },
      },
    });
    const inRange = gyms.map((g) => ({ g, d: this.distance(q, point(g.latitude, g.longitude)) })).filter((x) => x.d.inside);
    // Prices are compared in one currency: the one most of these gyms use.
    const used = new Map<string, number>();
    for (const { g } of inRange) used.set(g.currency, (used.get(g.currency) ?? 0) + 1);
    const currency = [...used].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'RWF';
    const rows = inRange
      .filter(({ g }) => g.showPricesPublicly && g.currency === currency)
      .map(({ g, d }) => {
        const c = cheapestByKind(g.plans.flatMap((p) => p.priceOptions));
        return {
          slug: g.slug,
          name: g.name,
          area: g.sector ?? g.district ?? null,
          distanceKm: d.km,
          dayPass: c.dayPass ?? null,
          monthly: c.monthly ?? null,
          threeMonths: c.threeMonths ?? null,
          year: c.year ?? null,
        };
      })
      .filter((r) => COMPARED_KINDS.some((k) => r[k] != null));
    const kinds = Object.fromEntries(
      COMPARED_KINDS.map((k) => {
        const xs = rows.map((r) => r[k]).filter((x): x is number => x != null);
        return [k, xs.length ? { min: Math.min(...xs), typical: median(xs), max: Math.max(...xs), gyms: xs.length, bands: priceBands(xs) } : null];
      }),
    ) as Record<ComparedKind, { min: number; typical: number; max: number; gyms: number; bands: { from: number; to: number | null; count: number }[] } | null>;
    // Open before 06:00 on a weekday (Mon–Fri) at the main branch: early birds.
    const early = inRange.filter(({ g }) => {
      const week = weekOf(g.branches[0]?.hours ?? []);
      return week.some((d) => d.dayOfWeek >= 1 && d.dayOfWeek <= 5 && !d.isClosed && (!d.opensAt || d.opensAt < '06:00'));
    }).length;
    rows.sort(
      (a, b) =>
        (q.near ? (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) : (a.monthly ?? Infinity) - (b.monthly ?? Infinity)) || a.name.localeCompare(b.name),
    );
    return {
      currency,
      stats: {
        listedGyms: inRange.length,
        gymsWithPrices: rows.length,
        typicalMonthly: kinds.monthly?.typical ?? null,
        cheapestDayPass: kinds.dayPass?.min ?? null,
        openBefore6: early,
      },
      kinds,
      rows: rows.slice(0, 200),
    };
  }
}
