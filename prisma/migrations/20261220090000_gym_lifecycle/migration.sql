-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "deleteAt" TIMESTAMPTZ(3),
ADD COLUMN     "deletedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deletionReason" TEXT,
ADD COLUMN     "pendingReason" TEXT,
ADD COLUMN     "pendingStatus" "TenantStatus",
ADD COLUMN     "pendingStatusAt" TIMESTAMPTZ(3),
ADD COLUMN     "statusChangedAt" TIMESTAMPTZ(3);


ALTER TABLE "tenants" ADD CONSTRAINT "tenants_pending_status_pair" CHECK (("pendingStatus" IS NULL) = ("pendingStatusAt" IS NULL));
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_delete_only_archived" CHECK ("deleteAt" IS NULL OR "status" = 'DEACTIVATED');
