-- CreateEnum
CREATE TYPE "EquipmentStatus" AS ENUM ('ACTIVE', 'OUT_OF_ORDER', 'RETIRED');

-- CreateEnum
CREATE TYPE "MaintenanceType" AS ENUM ('ROUTINE', 'REPAIR', 'INSPECTION', 'CLEANING');

-- CreateEnum
CREATE TYPE "MaintenanceStatus" AS ENUM ('OPEN', 'DONE', 'CANCELLED');

-- CreateTable
CREATE TABLE "equipment" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "branchId" UUID,
    "name" VARCHAR(180) NOT NULL,
    "category" VARCHAR(120),
    "brand" VARCHAR(120),
    "model" VARCHAR(120),
    "serialNumber" VARCHAR(120),
    "purchaseDate" DATE,
    "purchaseCost" INTEGER,
    "currency" VARCHAR(3) NOT NULL,
    "warrantyExpiresOn" DATE,
    "serviceIntervalDays" INTEGER,
    "nextServiceDue" DATE,
    "status" "EquipmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "notes" TEXT,
    "photoPath" TEXT,
    "retiredAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "equipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "equipment_maintenance" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "equipmentId" UUID NOT NULL,
    "type" "MaintenanceType" NOT NULL,
    "status" "MaintenanceStatus" NOT NULL DEFAULT 'OPEN',
    "description" TEXT NOT NULL,
    "scheduledFor" DATE,
    "reportedById" UUID,
    "completedOn" DATE,
    "completedById" UUID,
    "cost" INTEGER,
    "vendorName" VARCHAR(180),
    "performedBy" VARCHAR(180),
    "resolution" TEXT,
    "expenseId" UUID,
    "cancelReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "equipment_maintenance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "equipment_tenantId_status_idx" ON "equipment"("tenantId", "status");

-- CreateIndex
CREATE INDEX "equipment_tenantId_nextServiceDue_idx" ON "equipment"("tenantId", "nextServiceDue");

-- CreateIndex
CREATE UNIQUE INDEX "equipment_tenantId_id_key" ON "equipment"("tenantId", "id");

-- CreateIndex
CREATE INDEX "equipment_maintenance_tenantId_equipmentId_createdAt_idx" ON "equipment_maintenance"("tenantId", "equipmentId", "createdAt");

-- CreateIndex
CREATE INDEX "equipment_maintenance_tenantId_status_idx" ON "equipment_maintenance"("tenantId", "status");

-- AddForeignKey
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "equipment_maintenance" ADD CONSTRAINT "equipment_maintenance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "equipment_maintenance" ADD CONSTRAINT "equipment_maintenance_tenantId_equipmentId_fkey" FOREIGN KEY ("tenantId", "equipmentId") REFERENCES "equipment"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "equipment_maintenance" ADD CONSTRAINT "equipment_maintenance_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "expenses"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------- Rules ----------
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_cost_chk" CHECK ("purchaseCost" IS NULL OR "purchaseCost" >= 0);
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_interval_chk" CHECK ("serviceIntervalDays" IS NULL OR "serviceIntervalDays" BETWEEN 1 AND 3650);
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_retired_chk" CHECK (("status" = 'RETIRED') = ("retiredAt" IS NOT NULL));
ALTER TABLE "equipment_maintenance" ADD CONSTRAINT "maintenance_cost_chk" CHECK ("cost" IS NULL OR "cost" >= 0);
ALTER TABLE "equipment_maintenance" ADD CONSTRAINT "maintenance_done_chk" CHECK (("status" = 'DONE') = ("completedOn" IS NOT NULL));
ALTER TABLE "equipment_maintenance" ADD CONSTRAINT "maintenance_cancel_chk" CHECK (("status" = 'CANCELLED') = ("cancelReason" IS NOT NULL));
-- One expense pays for at most one maintenance record.
CREATE UNIQUE INDEX "maintenance_expense_once" ON "equipment_maintenance" ("expenseId") WHERE "expenseId" IS NOT NULL;
