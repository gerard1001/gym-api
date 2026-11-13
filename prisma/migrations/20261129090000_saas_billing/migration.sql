-- CreateTable
CREATE TABLE "saas_plans" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "description" TEXT,
    "monthlyPrice" INTEGER NOT NULL,
    "annualPrice" INTEGER NOT NULL,
    "maxMembers" INTEGER,
    "maxBranches" INTEGER,
    "maxStaff" INTEGER,
    "messagesPerMonth" INTEGER,
    "features" TEXT[],
    "isPublic" BOOLEAN NOT NULL DEFAULT true,
    "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "saas_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_saas_subscriptions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "interval" VARCHAR(10) NOT NULL DEFAULT 'MONTH',
    "status" VARCHAR(20) NOT NULL,
    "trialEndsAt" DATE,
    "currentPeriodStart" DATE,
    "currentPeriodEnd" DATE,
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "scheduledPlanId" UUID,
    "scheduledInterval" VARCHAR(10),
    "creditBalance" INTEGER NOT NULL DEFAULT 0,
    "suspendedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tenant_saas_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saas_invoices" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "planId" UUID NOT NULL,
    "interval" VARCHAR(10) NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "description" TEXT NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "subtotal" INTEGER NOT NULL,
    "creditApplied" INTEGER NOT NULL DEFAULT 0,
    "vatRate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "vatAmount" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL,
    "amountPaid" INTEGER NOT NULL DEFAULT 0,
    "status" VARCHAR(10) NOT NULL,
    "issuedOn" DATE NOT NULL,
    "dueOn" DATE NOT NULL,
    "paidAt" TIMESTAMPTZ(3),
    "voidReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "saas_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saas_payments" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reference" VARCHAR(120),
    "payerPhone" VARCHAR(20),
    "paidAt" TIMESTAMPTZ(3) NOT NULL,
    "note" TEXT,
    "status" VARCHAR(10) NOT NULL,
    "reportedById" UUID,
    "decidedById" UUID,
    "decidedAt" TIMESTAMPTZ(3),
    "rejectReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saas_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saas_notices" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "key" VARCHAR(120) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saas_notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_settings" (
    "key" VARCHAR(80) NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "saas_plans_code_key" ON "saas_plans"("code");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_saas_subscriptions_tenantId_key" ON "tenant_saas_subscriptions"("tenantId");

-- CreateIndex
CREATE INDEX "tenant_saas_subscriptions_status_idx" ON "tenant_saas_subscriptions"("status");

-- CreateIndex
CREATE UNIQUE INDEX "saas_invoices_number_key" ON "saas_invoices"("number");

-- CreateIndex
CREATE INDEX "saas_invoices_tenantId_status_idx" ON "saas_invoices"("tenantId", "status");

-- CreateIndex
CREATE INDEX "saas_invoices_status_dueOn_idx" ON "saas_invoices"("status", "dueOn");

-- CreateIndex
CREATE INDEX "saas_payments_status_createdAt_idx" ON "saas_payments"("status", "createdAt");

-- CreateIndex
CREATE INDEX "saas_payments_tenantId_idx" ON "saas_payments"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "saas_notices_tenantId_key_key" ON "saas_notices"("tenantId", "key");

-- AddForeignKey
ALTER TABLE "tenant_saas_subscriptions" ADD CONSTRAINT "tenant_saas_subscriptions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_saas_subscriptions" ADD CONSTRAINT "tenant_saas_subscriptions_planId_fkey" FOREIGN KEY ("planId") REFERENCES "saas_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_saas_subscriptions" ADD CONSTRAINT "tenant_saas_subscriptions_scheduledPlanId_fkey" FOREIGN KEY ("scheduledPlanId") REFERENCES "saas_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saas_invoices" ADD CONSTRAINT "saas_invoices_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saas_invoices" ADD CONSTRAINT "saas_invoices_planId_fkey" FOREIGN KEY ("planId") REFERENCES "saas_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saas_payments" ADD CONSTRAINT "saas_payments_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saas_payments" ADD CONSTRAINT "saas_payments_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "saas_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saas_notices" ADD CONSTRAINT "saas_notices_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- Rules ----------
ALTER TABLE "saas_plans" ADD CONSTRAINT "saas_plans_prices_chk" CHECK ("monthlyPrice" >= 0 AND "annualPrice" >= 0);
ALTER TABLE "saas_plans" ADD CONSTRAINT "saas_plans_status_chk" CHECK ("status" IN ('ACTIVE', 'ARCHIVED'));
ALTER TABLE "tenant_saas_subscriptions" ADD CONSTRAINT "tss_status_chk" CHECK ("status" IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED'));
ALTER TABLE "tenant_saas_subscriptions" ADD CONSTRAINT "tss_interval_chk" CHECK ("interval" IN ('MONTH', 'YEAR') AND ("scheduledInterval" IS NULL OR "scheduledInterval" IN ('MONTH', 'YEAR')));
ALTER TABLE "tenant_saas_subscriptions" ADD CONSTRAINT "tss_credit_chk" CHECK ("creditBalance" >= 0);
ALTER TABLE "tenant_saas_subscriptions" ADD CONSTRAINT "tss_trial_chk" CHECK ("status" <> 'TRIALING' OR "trialEndsAt" IS NOT NULL);
ALTER TABLE "saas_invoices" ADD CONSTRAINT "saas_invoices_status_chk" CHECK ("status" IN ('OPEN', 'PAID', 'VOID'));
ALTER TABLE "saas_invoices" ADD CONSTRAINT "saas_invoices_kind_chk" CHECK ("kind" IN ('RENEWAL', 'UPGRADE', 'MANUAL'));
ALTER TABLE "saas_invoices" ADD CONSTRAINT "saas_invoices_amounts_chk" CHECK ("subtotal" >= 0 AND "creditApplied" >= 0 AND "vatAmount" >= 0 AND "total" >= 0 AND "amountPaid" >= 0 AND "periodEnd" >= "periodStart");
ALTER TABLE "saas_invoices" ADD CONSTRAINT "saas_invoices_void_chk" CHECK (("status" = 'VOID') = ("voidReason" IS NOT NULL));
ALTER TABLE "saas_payments" ADD CONSTRAINT "saas_payments_status_chk" CHECK ("status" IN ('PENDING', 'CONFIRMED', 'REJECTED'));
ALTER TABLE "saas_payments" ADD CONSTRAINT "saas_payments_amount_chk" CHECK ("amount" > 0);
ALTER TABLE "saas_payments" ADD CONSTRAINT "saas_payments_rejected_chk" CHECK (("status" = 'REJECTED') = ("rejectReason" IS NOT NULL));
-- One renewal invoice per gym and period (VOID ones don't count).
CREATE UNIQUE INDEX "saas_invoices_renewal_once" ON "saas_invoices" ("tenantId", "periodStart") WHERE "kind" = 'RENEWAL' AND "status" <> 'VOID';
-- A transaction ID is reported once (rejected ones free it).
CREATE UNIQUE INDEX "saas_payments_reference_once" ON "saas_payments" ("method", lower("reference")) WHERE "reference" IS NOT NULL AND "status" <> 'REJECTED';
CREATE SEQUENCE "saas_invoice_number_seq";

-- ---------- Starting plans (placeholders; platform admins edit them) ----------
INSERT INTO "saas_plans" ("id", "code", "name", "description", "monthlyPrice", "annualPrice", "maxMembers", "maxBranches", "maxStaff", "messagesPerMonth", "features", "sortOrder", "updatedAt") VALUES
  (gen_random_uuid(), 'STARTER', 'Starter', 'For small gyms getting started', 15000, 150000, 150, 1, 3, 300, ARRAY[]::text[], 1, now()),
  (gen_random_uuid(), 'GROWTH', 'Growth', 'Classes, member page, automatic reminders and more', 35000, 350000, 500, 2, 10, 1500, ARRAY['classes','member_page','reminders','imports','expenses','equipment'], 2, now()),
  (gen_random_uuid(), 'PRO', 'Pro', 'Several branches, advanced reports, no member limit', 75000, 750000, NULL, 5, NULL, 5000, ARRAY['classes','member_page','reminders','imports','expenses','equipment','advanced_reports'], 3, now());

-- Existing gyms start a 30-day trial on Growth.
INSERT INTO "tenant_saas_subscriptions" ("id", "tenantId", "planId", "status", "trialEndsAt", "updatedAt")
SELECT gen_random_uuid(), t.id, (SELECT id FROM "saas_plans" WHERE code = 'GROWTH'), 'TRIALING', CURRENT_DATE + 30, now()
FROM "tenants" t;
