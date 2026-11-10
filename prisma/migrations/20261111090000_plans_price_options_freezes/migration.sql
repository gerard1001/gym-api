-- CreateEnum
CREATE TYPE "PricingKind" AS ENUM ('DAY_PASS', 'PERIOD', 'VISIT_PACK');

-- CreateEnum
CREATE TYPE "AdjustmentType" AS ENUM ('EXTEND', 'SHORTEN', 'CORRECT', 'FREEZE', 'UNFREEZE');

-- CreateEnum
CREATE TYPE "FreezeStatus" AS ENUM ('REQUESTED', 'ACTIVE', 'ENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PayerType" AS ENUM ('MEMBER', 'GROUP', 'COMPANY', 'OTHER');

-- AlterTable
ALTER TABLE "membership_plans" ADD COLUMN     "isPublic" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "subscriptions" ADD COLUMN     "billingAccountId" UUID,
ADD COLUMN     "branchId" UUID,
ADD COLUMN     "currency" VARCHAR(3) NOT NULL DEFAULT 'RWF',
ADD COLUMN     "discountAmount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "durationUnit" "DurationUnit",
ADD COLUMN     "durationValue" INTEGER,
ADD COLUMN     "memberGroupId" UUID,
ADD COLUMN     "priceOptionId" UUID,
ADD COLUMN     "priceOptionName" TEXT,
ADD COLUMN     "pricingKind" "PricingKind" NOT NULL DEFAULT 'PERIOD',
ADD COLUMN     "visitLimit" INTEGER,
ADD COLUMN     "visitsUsed" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "plan_price_options" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "label" VARCHAR(160) NOT NULL,
    "pricingKind" "PricingKind" NOT NULL,
    "durationValue" INTEGER,
    "durationUnit" "DurationUnit",
    "visitLimit" INTEGER,
    "validityDays" INTEGER,
    "basePrice" INTEGER NOT NULL,
    "salePrice" INTEGER,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'RWF',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "status" "PlanStatus" NOT NULL DEFAULT 'ACTIVE',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "plan_price_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_adjustments" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "adjustmentType" "AdjustmentType" NOT NULL,
    "previousStartDate" DATE,
    "previousEndDate" DATE,
    "newStartDate" DATE,
    "newEndDate" DATE,
    "reason" TEXT NOT NULL,
    "adjustedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "subscription_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "member_freezes" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "reason" TEXT,
    "status" "FreezeStatus" NOT NULL DEFAULT 'ACTIVE',
    "extendedDays" INTEGER NOT NULL DEFAULT 0,
    "approvedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "member_freezes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_accounts" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" VARCHAR(180) NOT NULL,
    "payerType" "PayerType" NOT NULL,
    "memberId" UUID,
    "groupId" UUID,
    "contactName" VARCHAR(180),
    "contactPhone" TEXT,
    "contactEmail" VARCHAR(255),
    "address" TEXT,
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "billing_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "plan_price_options_tenantId_id_key" ON "plan_price_options"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "plan_price_options_tenantId_planId_label_key" ON "plan_price_options"("tenantId", "planId", "label");

-- CreateIndex
CREATE INDEX "subscription_adjustments_tenantId_subscriptionId_idx" ON "subscription_adjustments"("tenantId", "subscriptionId");

-- CreateIndex
CREATE INDEX "member_freezes_tenantId_subscriptionId_idx" ON "member_freezes"("tenantId", "subscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_accounts_tenantId_id_key" ON "billing_accounts"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_accounts_tenantId_groupId_key" ON "billing_accounts"("tenantId", "groupId");

-- CreateIndex
CREATE UNIQUE INDEX "membership_plans_tenantId_id_key" ON "membership_plans"("tenantId", "id");

-- CreateIndex
CREATE INDEX "subscriptions_tenantId_billingAccountId_idx" ON "subscriptions"("tenantId", "billingAccountId");

-- CreateIndex
CREATE INDEX "subscriptions_tenantId_memberGroupId_idx" ON "subscriptions"("tenantId", "memberGroupId");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_tenantId_id_key" ON "subscriptions"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "plan_price_options" ADD CONSTRAINT "plan_price_options_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_price_options" ADD CONSTRAINT "plan_price_options_tenantId_planId_fkey" FOREIGN KEY ("tenantId", "planId") REFERENCES "membership_plans"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_priceOptionId_fkey" FOREIGN KEY ("priceOptionId") REFERENCES "plan_price_options"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_memberGroupId_fkey" FOREIGN KEY ("memberGroupId") REFERENCES "member_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_billingAccountId_fkey" FOREIGN KEY ("billingAccountId") REFERENCES "billing_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_adjustments" ADD CONSTRAINT "subscription_adjustments_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_adjustments" ADD CONSTRAINT "subscription_adjustments_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "subscriptions"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_freezes" ADD CONSTRAINT "member_freezes_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_freezes" ADD CONSTRAINT "member_freezes_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "subscriptions"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_accounts" ADD CONSTRAINT "billing_accounts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_accounts" ADD CONSTRAINT "billing_accounts_tenantId_memberId_fkey" FOREIGN KEY ("tenantId", "memberId") REFERENCES "members"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_accounts" ADD CONSTRAINT "billing_accounts_tenantId_groupId_fkey" FOREIGN KEY ("tenantId", "groupId") REFERENCES "member_groups"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ===================== Hand-written: backfill =====================

-- One default price option per existing plan, mirroring the plan's price and duration.
INSERT INTO "plan_price_options" ("id", "tenantId", "planId", "label", "pricingKind", "durationValue", "durationUnit",
                                  "basePrice", "currency", "isDefault", "status", "updatedAt")
SELECT gen_random_uuid(), p."tenantId", p.id,
       CASE WHEN p."durationUnit" = 'DAY' AND p."durationValue" = 1 THEN 'Day pass'
            ELSE p."durationValue" || ' ' || lower(p."durationUnit"::text) || CASE WHEN p."durationValue" > 1 THEN 's' ELSE '' END
       END,
       CASE WHEN p."durationUnit" = 'DAY' AND p."durationValue" = 1 THEN 'DAY_PASS'::"PricingKind" ELSE 'PERIOD'::"PricingKind" END,
       p."durationValue", p."durationUnit", p.price, t.currency, true, p.status, CURRENT_TIMESTAMP
FROM "membership_plans" p JOIN "tenants" t ON t.id = p."tenantId";

-- Existing subscriptions: link to that option and snapshot what was sold.
UPDATE "subscriptions" s
SET "priceOptionId" = o.id,
    "priceOptionName" = o.label,
    "pricingKind" = o."pricingKind",
    "durationValue" = o."durationValue",
    "durationUnit" = o."durationUnit",
    "currency" = o.currency
FROM "plan_price_options" o
WHERE o."planId" = s."planId" AND o."isDefault";

-- Branch where the membership was sold: the member's home branch.
UPDATE "subscriptions" s SET "branchId" = m."branchId" FROM "members" m WHERE m.id = s."memberId";

-- Suspended subscriptions become open-ended freezes (suspension is replaced by freezes).
INSERT INTO "member_freezes" ("id", "tenantId", "subscriptionId", "startDate", "reason", "status", "updatedAt")
SELECT gen_random_uuid(), "tenantId", id, COALESCE("suspendedAt", CURRENT_DATE), "suspendedReason", 'ACTIVE', CURRENT_TIMESTAMP
FROM "subscriptions" WHERE status = 'SUSPENDED';
UPDATE "subscriptions" SET status = 'ACTIVE', "suspendedAt" = NULL, "suspendedReason" = NULL WHERE status = 'SUSPENDED';

-- ===================== Hand-written: constraints =====================

-- At most one default option per plan.
CREATE UNIQUE INDEX "plan_price_options_one_default" ON "plan_price_options"("tenantId", "planId") WHERE "isDefault";

ALTER TABLE "plan_price_options"
  ADD CONSTRAINT "plan_price_options_prices_chk" CHECK ("basePrice" >= 0 AND ("salePrice" IS NULL OR ("salePrice" >= 0 AND "salePrice" <= "basePrice"))),
  ADD CONSTRAINT "plan_price_options_label_chk" CHECK (length(btrim("label")) > 0),
  ADD CONSTRAINT "plan_price_options_kind_chk" CHECK (
    ("pricingKind" = 'PERIOD' AND "durationValue" >= 1 AND "durationUnit" IS NOT NULL) OR
    ("pricingKind" = 'DAY_PASS') OR
    ("pricingKind" = 'VISIT_PACK' AND "visitLimit" >= 1 AND "validityDays" >= 1)
  );

ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_dates_chk" CHECK ("endDate" >= "startDate"),
  ADD CONSTRAINT "subscriptions_visits_chk" CHECK ("visitsUsed" >= 0 AND ("visitLimit" IS NULL OR "visitLimit" >= 1)),
  ADD CONSTRAINT "subscriptions_discount_chk" CHECK ("discountAmount" >= 0);

ALTER TABLE "member_freezes"
  ADD CONSTRAINT "member_freezes_dates_chk" CHECK ("endDate" IS NULL OR "endDate" >= "startDate"),
  ADD CONSTRAINT "member_freezes_extended_chk" CHECK ("extendedDays" >= 0);

ALTER TABLE "subscription_adjustments"
  ADD CONSTRAINT "subscription_adjustments_reason_chk" CHECK (length(btrim("reason")) > 0);

ALTER TABLE "billing_accounts"
  ADD CONSTRAINT "billing_accounts_name_chk" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "billing_accounts_payer_chk" CHECK (
    ("payerType" <> 'MEMBER' OR "memberId" IS NOT NULL) AND ("payerType" <> 'GROUP' OR "groupId" IS NOT NULL)
  );
