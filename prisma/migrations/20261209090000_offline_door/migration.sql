-- AlterTable
ALTER TABLE "attendance_records" ADD COLUMN     "offlineId" UUID,
ADD COLUMN     "syncedAt" TIMESTAMPTZ(3);

-- CreateIndex
CREATE UNIQUE INDEX "attendance_records_tenantId_offlineId_key" ON "attendance_records"("tenantId", "offlineId");

