-- CreateEnum
CREATE TYPE "DiscountValueType" AS ENUM ('PERCENT', 'FIXED', 'PRICE');

-- CreateEnum
CREATE TYPE "DiscountScope" AS ENUM ('PLAN', 'PRICE_OPTION', 'SUBSCRIPTION', 'GROUP');

-- CreateEnum
CREATE TYPE "DiscountStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "PromotionStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PromotionAudience" AS ENUM ('ALL', 'NEW_MEMBERS', 'RETURNING');

-- AlterTable
ALTER TABLE "member_groups" ADD COLUMN     "defaultDiscountId" UUID;

-- CreateTable
CREATE TABLE "discounts" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "scope" "DiscountScope" NOT NULL DEFAULT 'SUBSCRIPTION',
    "valueType" "DiscountValueType" NOT NULL,
    "value" INTEGER NOT NULL,
    "maxDiscountAmount" INTEGER,
    "minimumDurationValue" INTEGER,
    "minimumDurationUnit" "DurationUnit",
    "minimumGroupSize" INTEGER,
    "usageLimit" INTEGER,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "validFrom" DATE,
    "validUntil" DATE,
    "combinable" BOOLEAN NOT NULL DEFAULT false,
    "status" "DiscountStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "discounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discount_plans" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "discountId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discount_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_price_discounts" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "priceOptionId" UUID NOT NULL,
    "discountId" UUID NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "plan_price_discounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "code" VARCHAR(80),
    "discountId" UUID NOT NULL,
    "validFrom" DATE,
    "validUntil" DATE,
    "usageLimit" INTEGER,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "perMemberLimit" INTEGER,
    "audience" "PromotionAudience" NOT NULL DEFAULT 'ALL',
    "isPublic" BOOLEAN NOT NULL DEFAULT false,
    "status" "PromotionStatus" NOT NULL DEFAULT 'DRAFT',
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_discounts" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "discountId" UUID,
    "promotionId" UUID,
    "label" VARCHAR(160) NOT NULL,
    "valueType" "DiscountValueType" NOT NULL,
    "appliedValue" INTEGER NOT NULL,
    "discountAmount" INTEGER NOT NULL,
    "reason" TEXT,
    "approvedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "subscription_discounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_redemptions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "promotionId" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "redeemedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "promotion_redemptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "discounts_tenantId_status_idx" ON "discounts"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "discounts_tenantId_id_key" ON "discounts"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "discount_plans_tenantId_discountId_planId_key" ON "discount_plans"("tenantId", "discountId", "planId");

-- CreateIndex
CREATE INDEX "plan_price_discounts_tenantId_discountId_idx" ON "plan_price_discounts"("tenantId", "discountId");

-- CreateIndex
CREATE UNIQUE INDEX "plan_price_discounts_tenantId_priceOptionId_discountId_key" ON "plan_price_discounts"("tenantId", "priceOptionId", "discountId");

-- CreateIndex
CREATE INDEX "promotions_tenantId_status_idx" ON "promotions"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "promotions_tenantId_id_key" ON "promotions"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "promotions_tenantId_code_key" ON "promotions"("tenantId", "code");

-- CreateIndex
CREATE INDEX "subscription_discounts_tenantId_subscriptionId_idx" ON "subscription_discounts"("tenantId", "subscriptionId");

-- CreateIndex
CREATE INDEX "subscription_discounts_tenantId_discountId_idx" ON "subscription_discounts"("tenantId", "discountId");

-- CreateIndex
CREATE INDEX "subscription_discounts_tenantId_promotionId_idx" ON "subscription_discounts"("tenantId", "promotionId");

-- CreateIndex
CREATE INDEX "promotion_redemptions_tenantId_promotionId_memberId_idx" ON "promotion_redemptions"("tenantId", "promotionId", "memberId");

-- CreateIndex
CREATE UNIQUE INDEX "promotion_redemptions_tenantId_promotionId_subscriptionId_key" ON "promotion_redemptions"("tenantId", "promotionId", "subscriptionId");

-- AddForeignKey
ALTER TABLE "member_groups" ADD CONSTRAINT "member_groups_defaultDiscountId_fkey" FOREIGN KEY ("defaultDiscountId") REFERENCES "discounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discounts" ADD CONSTRAINT "discounts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discount_plans" ADD CONSTRAINT "discount_plans_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discount_plans" ADD CONSTRAINT "discount_plans_tenantId_discountId_fkey" FOREIGN KEY ("tenantId", "discountId") REFERENCES "discounts"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discount_plans" ADD CONSTRAINT "discount_plans_tenantId_planId_fkey" FOREIGN KEY ("tenantId", "planId") REFERENCES "membership_plans"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_price_discounts" ADD CONSTRAINT "plan_price_discounts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_price_discounts" ADD CONSTRAINT "plan_price_discounts_tenantId_priceOptionId_fkey" FOREIGN KEY ("tenantId", "priceOptionId") REFERENCES "plan_price_options"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_price_discounts" ADD CONSTRAINT "plan_price_discounts_tenantId_discountId_fkey" FOREIGN KEY ("tenantId", "discountId") REFERENCES "discounts"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_tenantId_discountId_fkey" FOREIGN KEY ("tenantId", "discountId") REFERENCES "discounts"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_discounts" ADD CONSTRAINT "subscription_discounts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_discounts" ADD CONSTRAINT "subscription_discounts_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "subscriptions"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_discounts" ADD CONSTRAINT "subscription_discounts_discountId_fkey" FOREIGN KEY ("discountId") REFERENCES "discounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_discounts" ADD CONSTRAINT "subscription_discounts_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "promotions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_tenantId_promotionId_fkey" FOREIGN KEY ("tenantId", "promotionId") REFERENCES "promotions"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_tenantId_memberId_fkey" FOREIGN KEY ("tenantId", "memberId") REFERENCES "members"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "subscriptions"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ===================== Hand-written: backfill =====================

-- Existing sale-price savings become discount lines, so subscriptions.discountAmount = sum of its lines.
INSERT INTO "subscription_discounts" ("id", "tenantId", "subscriptionId", "label", "valueType", "appliedValue", "discountAmount", "updatedAt")
SELECT gen_random_uuid(), s."tenantId", s.id, 'Sale price' || COALESCE(' (' || s."priceOptionName" || ')', ''), 'FIXED', s."discountAmount", s."discountAmount", CURRENT_TIMESTAMP
FROM "subscriptions" s WHERE s."discountAmount" > 0;

-- ===================== Hand-written: constraints =====================

ALTER TABLE "discounts"
  ADD CONSTRAINT "discounts_name_chk" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "discounts_value_chk" CHECK (
    ("valueType" = 'PERCENT' AND "value" BETWEEN 1 AND 10000) OR
    ("valueType" = 'FIXED' AND "value" >= 1) OR
    ("valueType" = 'PRICE' AND "value" >= 0)
  ),
  ADD CONSTRAINT "discounts_price_not_combinable_chk" CHECK ("valueType" <> 'PRICE' OR NOT "combinable"),
  ADD CONSTRAINT "discounts_max_chk" CHECK ("maxDiscountAmount" IS NULL OR "maxDiscountAmount" >= 1),
  ADD CONSTRAINT "discounts_usage_chk" CHECK ("usageCount" >= 0 AND ("usageLimit" IS NULL OR "usageLimit" >= 1)),
  ADD CONSTRAINT "discounts_dates_chk" CHECK ("validFrom" IS NULL OR "validUntil" IS NULL OR "validUntil" >= "validFrom"),
  ADD CONSTRAINT "discounts_min_duration_chk" CHECK (("minimumDurationValue" IS NULL) = ("minimumDurationUnit" IS NULL) AND ("minimumDurationValue" IS NULL OR "minimumDurationValue" >= 1)),
  ADD CONSTRAINT "discounts_min_group_chk" CHECK ("minimumGroupSize" IS NULL OR "minimumGroupSize" >= 1);

ALTER TABLE "promotions"
  ADD CONSTRAINT "promotions_name_chk" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "promotions_code_chk" CHECK ("code" IS NULL OR ("code" = upper("code") AND length(btrim("code")) > 0)),
  ADD CONSTRAINT "promotions_usage_chk" CHECK ("usageCount" >= 0 AND ("usageLimit" IS NULL OR "usageLimit" >= 1) AND ("perMemberLimit" IS NULL OR "perMemberLimit" >= 1)),
  ADD CONSTRAINT "promotions_dates_chk" CHECK ("validFrom" IS NULL OR "validUntil" IS NULL OR "validUntil" >= "validFrom");

ALTER TABLE "subscription_discounts"
  ADD CONSTRAINT "subscription_discounts_amount_chk" CHECK ("discountAmount" >= 0 AND "appliedValue" >= 0),
  ADD CONSTRAINT "subscription_discounts_label_chk" CHECK (length(btrim("label")) > 0);
