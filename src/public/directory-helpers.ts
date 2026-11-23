import { Prisma } from '@prisma/client';
import { GYM_AMENITIES, GYM_AMENITY_LABELS } from '../shared';
import { decimalToNumber, fromDbTime } from '../common/db-values';
import type { DayHours } from '../attendance/opening-hours';

/**
 * Shared by the public directory endpoints: only gyms whose owner listed them, GymPin approved and has
 * not taken down, and that are active; distances; hours. Every /public read goes through `listed`
 * (or LISTED_SQL in raw queries), so the two must say the same thing.
 */
export const listed: Prisma.TenantWhereInput = { isListed: true, status: 'ACTIVE', listingReview: 'APPROVED', listingHiddenAt: null };
/** `listed` for raw SQL on "tenants". */
export const LISTED_SQL = Prisma.sql`"isListed" AND status = 'ACTIVE' AND "listingReview" = 'APPROVED' AND "listingHiddenAt" IS NULL`;

/** Listed right now (the gym page editor's and the admin's "live"). */
export const isLive = (t: { isListed: boolean; status: string; listingReview: string | null; listingHiddenAt: Date | null }) =>
  t.isListed && t.status === 'ACTIVE' && t.listingReview === 'APPROVED' && !t.listingHiddenAt;
export const SLUG_RE = /^[a-z0-9-]{1,80}$/;

const EARTH_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in km (Haversine). */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Box around a point that contains every point within `km` (pre-filter before Haversine). */
export function boundingBox(p: { lat: number; lng: number }, km: number) {
  const dLat = (km / EARTH_KM) * (180 / Math.PI);
  const dLng = dLat / Math.max(Math.cos(rad(p.lat)), 0.01);
  return { minLat: p.lat - dLat, maxLat: p.lat + dLat, minLng: p.lng - dLng, maxLng: p.lng + dLng };
}

export const coords = (t: { latitude: Prisma.Decimal | null; longitude: Prisma.Decimal | null }): { latitude: number | null; longitude: number | null } => {
  const lat = decimalToNumber(t.latitude);
  const lng = decimalToNumber(t.longitude);
  return lat != null && lng != null ? { latitude: lat, longitude: lng } : { latitude: null, longitude: null };
};

/** A branch's week and coming closures, loaded with it (closures overlapping the next `days`). */
export const hoursInclude = (days = 8) =>
  ({
    hours: true,
    closures: { where: { endsAt: { gt: new Date() }, startsAt: { lt: new Date(Date.now() + days * 86_400_000) } }, orderBy: { startsAt: 'asc' } },
  }) satisfies Prisma.BranchInclude;

export const weekOf = (hours: { dayOfWeek: number; opensAt: Date | null; closesAt: Date | null; isClosed: boolean }[]): DayHours[] =>
  hours
    .map((h) => ({ dayOfWeek: h.dayOfWeek, opensAt: fromDbTime(h.opensAt), closesAt: fromDbTime(h.closesAt), isClosed: h.isClosed }))
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek);

/** Amenity keys whose label matches a search ("show" → showers). */
export const amenitiesMatching = (q: string) =>
  GYM_AMENITIES.filter((a) => GYM_AMENITY_LABELS[a].toLowerCase().includes(q.toLowerCase()) || a.includes(q.toLowerCase()));
