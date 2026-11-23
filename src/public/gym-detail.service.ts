import { Injectable } from '@nestjs/common';
import type { GymPost, Prisma } from '@prisma/client';
import { todayInTimezone, type GymAmenity } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { liveWhere, PageService, type SocialLinks } from '../page/page.service';
import { GymEventsService } from '../gym-events/gym-events.service';
import { signedMediaUrl } from '../files/signed-media';
import { fileStem } from '../files/storage.service';
import { toZonedIso } from '../common/tz';
import { coords, hoursInclude, weekOf } from './directory-helpers';
import { openStatus } from './open-status';

/** How stored files become links on the gym page. */
export interface GymMediaUrls {
  image: (slug: string, path: string) => string;
  logo: (slug: string, path: string) => string;
}

/** The public site's own routes (they only serve what a listed gym has published). */
export const PUBLIC_MEDIA: GymMediaUrls = {
  image: (slug, path) => `/api/public/gyms/${slug}/images/${path.split('/')[1]}`,
  // The logo's address stays the same when it is replaced: ?v= (the file name) makes each upload a new link.
  logo: (slug, path) => `/api/public/gyms/${slug}/logo?v=${fileStem(path)}`,
};

/** Short-lived signed links: the page of a gym that is not public (yet), for GymPin's reviewers. */
export const SIGNED_MEDIA: GymMediaUrls = {
  image: (_slug, path) => signedMediaUrl(path),
  logo: (_slug, path) => signedMediaUrl(path),
};

/** The gym page as visitors see it: the public site, and the admin's preview before approval. */
@Injectable()
export class GymDetailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly page: PageService,
    private readonly events: GymEventsService,
  ) {}

  /** Published public events of a gym that have not ended, soonest first. */
  async upcomingEvents(t: { id: string; slug: string }, take: number, media: GymMediaUrls = PUBLIC_MEDIA) {
    const rows = await this.prisma.system.gymEvent.findMany({
      where: { tenantId: t.id, status: 'PUBLISHED', visibility: 'PUBLIC', endsAt: { gt: new Date() } },
      orderBy: { startsAt: 'asc' },
      take,
      include: { branch: { select: { name: true } } },
    });
    const seats = await this.events.seats(rows.map((r) => r.id));
    return rows.map((e) => this.events.presentPublic(e, seats.get(e.id)!, (path) => media.image(t.slug, path)));
  }

  post(slug: string, p: GymPost, media: GymMediaUrls = PUBLIC_MEDIA) {
    const { hiddenReason: _h, status: _s, updatedAt: _u, ...rest } = this.page.presentPost(p, (path) => media.image(slug, path));
    return rest;
  }

  postCard(slug: string, p: GymPost, media: GymMediaUrls = PUBLIC_MEDIA) {
    const { hiddenReason: _h, status: _s, updatedAt: _u, ...rest } = this.page.presentPostSummary(p, (path) => media.image(slug, path));
    return rest;
  }

  /** The page of the first gym matching `where`, or null. */
  async detail(where: Prisma.TenantWhereInput, media: GymMediaUrls = PUBLIC_MEDIA) {
    const t = await this.prisma.system.tenant.findFirst({
      where,
      include: {
        branches: {
          where: { status: 'ACTIVE' },
          orderBy: [{ createdAt: 'asc' }],
          select: { id: true, name: true, address: true, phone: true, district: true, latitude: true, longitude: true, ...hoursInclude(30) },
        },
        plans: {
          where: { status: 'ACTIVE', isPublic: true },
          orderBy: { price: 'asc' },
          include: { priceOptions: { where: { status: 'ACTIVE' }, orderBy: [{ sortOrder: 'asc' }, { basePrice: 'asc' }] } },
        },
        galleryImages: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
        staff: { where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, include: { user: { select: { fullName: true } }, profile: true } },
      },
    });
    if (!t) return null;
    const image = (path: string) => media.image(t.slug, path);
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
      branches: t.branches.map((b) => {
        const week = weekOf(b.hours);
        return {
          id: b.id,
          name: b.name,
          address: b.address,
          phone: b.phone,
          district: b.district,
          ...coords(b),
          /** The days the gym set (0 = Sunday); a day left out is closed. Empty = no hours set. */
          hours: week,
          ...openStatus(new Date(), t.timezone, week, b.closures),
          /** Closed days coming up (next 30 days), in gym time. */
          closures: b.closures.map((c) => ({
            name: c.name,
            startsAt: toZonedIso(c.startsAt, t.timezone),
            endsAt: toZonedIso(c.endsAt, t.timezone),
            reason: c.reason,
          })),
        };
      }),
      phone: t.phone,
      email: t.email,
      openingHours: t.openingHours,
      currency: t.currency,
      logoUrl: t.logoPath ? media.logo(t.slug, t.logoPath) : null,
      coverUrl: t.coverImagePath ? image(t.coverImagePath) : null,
      brandColor: t.brandColor,
      amenities: t.amenities as GymAmenity[],
      activities: t.activities,
      socialLinks: (t.socialLinks as SocialLinks | null) ?? {},
      gallery: t.galleryImages.map((g) => ({ url: image(g.path), caption: g.caption })),
      trainers: t.staff
        .filter((s) => s.profile?.showOnPage)
        .map((s) => ({
          name: s.user.fullName,
          jobTitle: s.profile!.jobTitle,
          bio: s.profile!.publicBio,
          specialties: s.profile!.specialties,
          photoUrl: s.profile!.photoPath ? image(s.profile!.photoPath) : null,
        })),
      /** Classes in the next 7 days (gym time). */
      timetable: await this.page.publicTimetable(t.id, t.timezone, todayInTimezone(t.timezone)),
      /** Latest public posts (pinned first); more via /public/gyms/:slug/posts. */
      posts: posts.map((p) => this.postCard(t.slug, p, media)),
      postsTotal,
      /** Next 3 events (more via /public/gyms/:slug/events). */
      events: await this.upcomingEvents(t, 3, media),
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
}
