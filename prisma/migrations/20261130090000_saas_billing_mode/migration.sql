-- AlterTable
ALTER TABLE "saas_invoices" ADD COLUMN     "discountAmount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "tenant_saas_subscriptions" ADD COLUMN     "dealNote" TEXT,
ADD COLUMN     "discountPercent" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "freeForever" BOOLEAN NOT NULL DEFAULT false;


-- ---------- Rules ----------
ALTER TABLE "tenant_saas_subscriptions" ADD CONSTRAINT "tss_discount_chk" CHECK ("discountPercent" BETWEEN 0 AND 100);
ALTER TABLE "saas_invoices" ADD CONSTRAINT "saas_invoices_discount_chk" CHECK ("discountAmount" >= 0 AND "discountAmount" <= "subtotal");
