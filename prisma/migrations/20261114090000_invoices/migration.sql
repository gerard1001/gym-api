-- Section 6: invoices and invoice lines; allocations can name the invoice they paid.

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID');

-- AlterTable
ALTER TABLE "payment_allocations" ADD COLUMN     "invoiceId" UUID;

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "invoiceNumber" TEXT,
    "memberId" UUID,
    "billingAccountId" UUID,
    "branchId" UUID,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'DRAFT',
    "periodStart" DATE,
    "periodEnd" DATE,
    "issuedAt" TIMESTAMPTZ(3),
    "dueDate" DATE,
    "subtotal" INTEGER NOT NULL DEFAULT 0,
    "discountTotal" INTEGER NOT NULL DEFAULT 0,
    "taxTotal" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL DEFAULT 0,
    "amountPaid" INTEGER NOT NULL DEFAULT 0,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'RWF',
    "notes" TEXT,
    "voidedAt" TIMESTAMPTZ(3),
    "voidedById" UUID,
    "voidReason" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_lines" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "subscriptionId" UUID,
    "itemName" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unitPrice" INTEGER NOT NULL,
    "discountAmount" INTEGER NOT NULL DEFAULT 0,
    "taxAmount" INTEGER NOT NULL DEFAULT 0,
    "lineTotal" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "invoice_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "invoices_tenantId_status_idx" ON "invoices"("tenantId", "status");

-- CreateIndex
CREATE INDEX "invoices_tenantId_billingAccountId_idx" ON "invoices"("tenantId", "billingAccountId");

-- CreateIndex
CREATE INDEX "invoices_tenantId_memberId_idx" ON "invoices"("tenantId", "memberId");

-- CreateIndex
CREATE INDEX "invoices_tenantId_dueDate_idx" ON "invoices"("tenantId", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_tenantId_id_key" ON "invoices"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_tenantId_invoiceNumber_key" ON "invoices"("tenantId", "invoiceNumber");

-- CreateIndex
CREATE INDEX "invoice_lines_tenantId_invoiceId_idx" ON "invoice_lines"("tenantId", "invoiceId");

-- CreateIndex
CREATE INDEX "invoice_lines_tenantId_subscriptionId_idx" ON "invoice_lines"("tenantId", "subscriptionId");

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_billingAccountId_fkey" FOREIGN KEY ("billingAccountId") REFERENCES "billing_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_tenantId_invoiceId_fkey" FOREIGN KEY ("tenantId", "invoiceId") REFERENCES "invoices"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "subscriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- Rules ----------
-- A membership is on at most one live (not voided) invoice.
CREATE UNIQUE INDEX "invoice_lines_one_live_invoice" ON "invoice_lines"("subscriptionId") WHERE "active" AND "subscriptionId" IS NOT NULL;

ALTER TABLE "invoices" ADD CONSTRAINT "invoices_payer_chk" CHECK (num_nonnulls("memberId", "billingAccountId") = 1);
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_amounts_chk" CHECK (
  "subtotal" >= 0 AND "discountTotal" >= 0 AND "taxTotal" >= 0 AND "amountPaid" >= 0
  AND "total" = "subtotal" - "discountTotal" + "taxTotal" AND "amountPaid" <= "total");
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_number_chk" CHECK (("status" = 'DRAFT') = ("invoiceNumber" IS NULL));
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_issued_chk" CHECK ("status" = 'DRAFT' OR "issuedAt" IS NOT NULL);
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_void_chk" CHECK (("status" = 'VOID') = ("voidedAt" IS NOT NULL));
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_period_chk" CHECK ("periodStart" IS NULL OR "periodEnd" IS NULL OR "periodEnd" >= "periodStart");
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_amounts_chk" CHECK (
  "quantity" >= 1 AND "unitPrice" >= 0 AND "discountAmount" >= 0 AND "taxAmount" >= 0
  AND "lineTotal" = "quantity" * "unitPrice" - "discountAmount" + "taxAmount" AND "lineTotal" >= 0);
