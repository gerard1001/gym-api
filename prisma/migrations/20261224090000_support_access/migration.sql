-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "viaSupport" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "supportSince" TIMESTAMPTZ(3);

-- Support access is always inside a gym.
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_support_needs_tenant" CHECK ("supportSince" IS NULL OR "tenantId" IS NOT NULL);
