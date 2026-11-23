import type { Prisma, Tenant } from '@prisma/client';
import { isLive } from '../public/directory-helpers';

type ListingFields = Pick<
  Tenant,
  'isListed' | 'status' | 'listingReview' | 'listingReviewReason' | 'listingSubmittedAt' | 'listingReviewedAt' | 'listingHiddenAt' | 'listingHiddenReason'
>;

/** Where the gym stands with the directory (GET /page and GET /tenant `listing`). */
export function listingStatus(t: ListingFields) {
  return {
    review: t.listingReview,
    reason: t.listingReview === 'REJECTED' ? t.listingReviewReason : null,
    submittedAt: t.listingSubmittedAt,
    reviewedAt: t.listingReviewedAt,
    hidden: !!t.listingHiddenAt,
    hiddenReason: t.listingHiddenReason,
    live: isLive(t),
  };
}

/** A new review request: replaces an earlier decision (the audit log keeps it). */
export const submitForReview = (now = new Date()): Prisma.TenantUncheckedUpdateInput => ({
  listingReview: 'PENDING',
  listingSubmittedAt: now,
  listingReviewReason: null,
  listingReviewedAt: null,
  listingReviewedById: null,
});

/**
 * What switching the owner's `isListed` does to the review. On asks GymPin for a review unless the
 * gym is already approved (first time, or again after a rejection); off while waiting withdraws the
 * request. Once approved, listing goes off and on without a new review. Null: nothing changes.
 */
export function listingToggle(t: Pick<Tenant, 'isListed' | 'listingReview'>, isListed: boolean | undefined, now = new Date()) {
  if (isListed === undefined || isListed === t.isListed) return null;
  if (isListed && t.listingReview !== 'APPROVED') return { event: 'submitted' as const, data: submitForReview(now) };
  if (!isListed && t.listingReview === 'PENDING')
    return { event: 'withdrawn' as const, data: { listingReview: null, listingSubmittedAt: null } satisfies Prisma.TenantUncheckedUpdateInput };
  return null;
}
