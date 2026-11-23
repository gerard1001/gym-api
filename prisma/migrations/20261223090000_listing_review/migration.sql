-- CreateEnum
CREATE TYPE "ListingReview" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ListingReportReason" AS ENUM ('FAKE', 'CLOSED', 'WRONG_INFO', 'OFFENSIVE', 'OTHER');

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "listingHiddenAt" TIMESTAMPTZ(3),
ADD COLUMN     "listingHiddenReason" TEXT,
ADD COLUMN     "listingReview" "ListingReview",
ADD COLUMN     "listingReviewReason" TEXT,
ADD COLUMN     "listingReviewedAt" TIMESTAMPTZ(3),
ADD COLUMN     "listingReviewedById" UUID,
ADD COLUMN     "listingSubmittedAt" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "gym_listing_reports" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "reason" "ListingReportReason" NOT NULL,
    "details" VARCHAR(500),
    "contact" VARCHAR(120),
    "ip" VARCHAR(64),
    "resolvedAt" TIMESTAMPTZ(3),
    "resolvedById" UUID,
    "resolution" VARCHAR(10),
    "resolutionNote" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gym_listing_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gym_listing_reports_resolvedAt_createdAt_idx" ON "gym_listing_reports"("resolvedAt", "createdAt");

-- CreateIndex
CREATE INDEX "gym_listing_reports_tenantId_resolvedAt_idx" ON "gym_listing_reports"("tenantId", "resolvedAt");

-- CreateIndex
CREATE INDEX "tenants_listingReview_listingSubmittedAt_idx" ON "tenants"("listingReview", "listingSubmittedAt");

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_listingReviewedById_fkey" FOREIGN KEY ("listingReviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gym_listing_reports" ADD CONSTRAINT "gym_listing_reports_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gym_listing_reports" ADD CONSTRAINT "gym_listing_reports_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Gyms already in the directory stay there: they count as approved (reviewedAt null = before reviews began).
UPDATE "tenants" SET "listingReview" = 'APPROVED' WHERE "isListed" = true AND "deletedAt" IS NULL;

ALTER TABLE "tenants" ADD CONSTRAINT "tenants_listing_hidden_pair" CHECK (("listingHiddenAt" IS NULL) = ("listingHiddenReason" IS NULL));
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_listing_hidden_only_approved" CHECK ("listingHiddenAt" IS NULL OR "listingReview" = 'APPROVED');
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_listing_reason_only_rejected" CHECK ("listingReviewReason" IS NULL OR "listingReview" = 'REJECTED');
ALTER TABLE "gym_listing_reports" ADD CONSTRAINT "gym_listing_reports_resolution" CHECK ("resolution" IS NULL OR "resolution" IN ('DISMISS', 'HIDE'));
ALTER TABLE "gym_listing_reports" ADD CONSTRAINT "gym_listing_reports_resolved_pair" CHECK (("resolvedAt" IS NULL) = ("resolution" IS NULL));
