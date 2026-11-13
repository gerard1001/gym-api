-- CreateEnum
CREATE TYPE "PaymentClaimStatus" AS ENUM ('PENDING', 'CONFIRMED', 'REJECTED', 'CANCELLED');

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "paymentDetails" JSONB;

-- CreateTable
CREATE TABLE "member_access_links" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_access_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_claims" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "planId" UUID,
    "priceOptionId" UUID,
    "expectedAmount" INTEGER,
    "amount" INTEGER NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reference" VARCHAR(120) NOT NULL,
    "paidAt" TIMESTAMPTZ(3) NOT NULL,
    "note" TEXT,
    "promotionCode" VARCHAR(40),
    "status" "PaymentClaimStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" UUID,
    "decidedAt" TIMESTAMPTZ(3),
    "rejectReason" TEXT,
    "subscriptionId" UUID,
    "paymentId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_claims_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "member_access_links_tokenHash_key" ON "member_access_links"("tokenHash");

-- CreateIndex
CREATE INDEX "member_access_links_tenantId_memberId_idx" ON "member_access_links"("tenantId", "memberId");

-- CreateIndex
CREATE INDEX "payment_claims_tenantId_status_createdAt_idx" ON "payment_claims"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "payment_claims_tenantId_memberId_idx" ON "payment_claims"("tenantId", "memberId");

-- AddForeignKey
ALTER TABLE "member_access_links" ADD CONSTRAINT "member_access_links_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_access_links" ADD CONSTRAINT "member_access_links_tenantId_memberId_fkey" FOREIGN KEY ("tenantId", "memberId") REFERENCES "members"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_claims" ADD CONSTRAINT "payment_claims_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_claims" ADD CONSTRAINT "payment_claims_tenantId_memberId_fkey" FOREIGN KEY ("tenantId", "memberId") REFERENCES "members"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- Rules ----------
ALTER TABLE "payment_claims" ADD CONSTRAINT "payment_claims_amount_chk" CHECK ("amount" > 0);
ALTER TABLE "payment_claims" ADD CONSTRAINT "payment_claims_kind_chk" CHECK (("kind" = 'RENEW' AND ("planId" IS NOT NULL OR "priceOptionId" IS NOT NULL)) OR ("kind" = 'BALANCE' AND "planId" IS NULL AND "priceOptionId" IS NULL));
ALTER TABLE "payment_claims" ADD CONSTRAINT "payment_claims_rejected_chk" CHECK (("status" = 'REJECTED') = ("rejectReason" IS NOT NULL));
ALTER TABLE "payment_claims" ADD CONSTRAINT "payment_claims_confirmed_chk" CHECK ("status" <> 'CONFIRMED' OR "paymentId" IS NOT NULL);
-- A transaction ID is claimed once per gym and method (rejected / cancelled claims free it again).
CREATE UNIQUE INDEX "payment_claims_reference_once" ON "payment_claims" ("tenantId", "method", lower("reference")) WHERE "status" IN ('PENDING', 'CONFIRMED');
