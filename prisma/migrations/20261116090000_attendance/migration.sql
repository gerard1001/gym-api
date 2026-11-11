-- CreateEnum
CREATE TYPE "DoorPolicy" AS ENUM ('ALLOW', 'WARN', 'BLOCK');

-- CreateEnum
CREATE TYPE "AttendanceMethod" AS ENUM ('MANUAL', 'QR', 'KIOSK');

-- AlterTable
ALTER TABLE "members" ADD COLUMN     "lastVisitAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "checkInWhenExpired" "DoorPolicy" NOT NULL DEFAULT 'WARN',
ADD COLUMN     "checkInWhenOwing" "DoorPolicy" NOT NULL DEFAULT 'ALLOW';

-- CreateTable
CREATE TABLE "attendance_records" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "branchId" UUID,
    "memberId" UUID NOT NULL,
    "subscriptionId" UUID,
    "checkedInAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkedOutAt" TIMESTAMPTZ(3),
    "method" "AttendanceMethod" NOT NULL DEFAULT 'MANUAL',
    "allowed" BOOLEAN NOT NULL,
    "status" VARCHAR(40) NOT NULL,
    "message" TEXT NOT NULL,
    "overrideReason" TEXT,
    "visitCounted" BOOLEAN NOT NULL DEFAULT false,
    "recordedById" UUID,
    "voidedAt" TIMESTAMPTZ(3),
    "voidedById" UUID,
    "voidReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "member_qr_codes" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedById" UUID,
    "revokedAt" TIMESTAMPTZ(3),
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_qr_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "attendance_records_tenantId_checkedInAt_idx" ON "attendance_records"("tenantId", "checkedInAt");

-- CreateIndex
CREATE INDEX "attendance_records_tenantId_memberId_checkedInAt_idx" ON "attendance_records"("tenantId", "memberId", "checkedInAt");

-- CreateIndex
CREATE INDEX "attendance_records_subscriptionId_idx" ON "attendance_records"("subscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "member_qr_codes_tokenHash_key" ON "member_qr_codes"("tokenHash");

-- CreateIndex
CREATE INDEX "member_qr_codes_tenantId_memberId_idx" ON "member_qr_codes"("tenantId", "memberId");

-- AddForeignKey
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_tenantId_memberId_fkey" FOREIGN KEY ("tenantId", "memberId") REFERENCES "members"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_qr_codes" ADD CONSTRAINT "member_qr_codes_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_qr_codes" ADD CONSTRAINT "member_qr_codes_tenantId_memberId_fkey" FOREIGN KEY ("tenantId", "memberId") REFERENCES "members"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- Rules ----------
-- One live QR code per member (revoked ones are kept for history).
CREATE UNIQUE INDEX "member_qr_codes_one_live" ON "member_qr_codes" ("tenantId", "memberId") WHERE "revokedAt" IS NULL;

-- An override reason only on a check-in that let the member in.
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_override_chk" CHECK ("overrideReason" IS NULL OR "allowed");
-- A visit is counted only on an allowed check-in against a membership.
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_visit_chk" CHECK (NOT "visitCounted" OR ("allowed" AND "subscriptionId" IS NOT NULL));
-- Voided together: when, why.
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_void_chk" CHECK (("voidedAt" IS NULL) = ("voidReason" IS NULL));
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_checkout_chk" CHECK ("checkedOutAt" IS NULL OR "checkedOutAt" >= "checkedInAt");
