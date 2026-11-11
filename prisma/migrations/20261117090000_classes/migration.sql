-- CreateEnum
CREATE TYPE "ClassStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ClassSessionStatus" AS ENUM ('SCHEDULED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('BOOKED', 'WAITLISTED', 'CANCELLED', 'ATTENDED', 'NO_SHOW');

-- CreateTable
CREATE TABLE "classes" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "branchId" UUID,
    "name" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "defaultCapacity" INTEGER,
    "defaultDurationMinutes" INTEGER NOT NULL DEFAULT 60,
    "color" VARCHAR(7),
    "status" "ClassStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "classes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "class_sessions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "classId" UUID NOT NULL,
    "branchId" UUID,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "capacity" INTEGER,
    "trainerId" UUID,
    "status" "ClassSessionStatus" NOT NULL DEFAULT 'SCHEDULED',
    "cancelReason" TEXT,
    "notes" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "class_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "class_bookings" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "status" "BookingStatus" NOT NULL DEFAULT 'BOOKED',
    "bookedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMPTZ(3),
    "attendanceId" UUID,
    "bookedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "class_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "classes_tenantId_id_key" ON "classes"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "classes_tenantId_name_key" ON "classes"("tenantId", "name");

-- CreateIndex
CREATE INDEX "class_sessions_tenantId_startsAt_idx" ON "class_sessions"("tenantId", "startsAt");

-- CreateIndex
CREATE INDEX "class_sessions_tenantId_classId_startsAt_idx" ON "class_sessions"("tenantId", "classId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "class_sessions_tenantId_id_key" ON "class_sessions"("tenantId", "id");

-- CreateIndex
CREATE INDEX "class_bookings_tenantId_memberId_idx" ON "class_bookings"("tenantId", "memberId");

-- CreateIndex
CREATE UNIQUE INDEX "class_bookings_sessionId_memberId_key" ON "class_bookings"("sessionId", "memberId");

-- AddForeignKey
ALTER TABLE "classes" ADD CONSTRAINT "classes_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "classes" ADD CONSTRAINT "classes_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_tenantId_classId_fkey" FOREIGN KEY ("tenantId", "classId") REFERENCES "classes"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_trainerId_fkey" FOREIGN KEY ("trainerId") REFERENCES "staff_memberships"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_bookings" ADD CONSTRAINT "class_bookings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_bookings" ADD CONSTRAINT "class_bookings_tenantId_sessionId_fkey" FOREIGN KEY ("tenantId", "sessionId") REFERENCES "class_sessions"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_bookings" ADD CONSTRAINT "class_bookings_tenantId_memberId_fkey" FOREIGN KEY ("tenantId", "memberId") REFERENCES "members"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- Rules ----------
ALTER TABLE "classes" ADD CONSTRAINT "classes_capacity_chk" CHECK ("defaultCapacity" IS NULL OR "defaultCapacity" > 0);
ALTER TABLE "classes" ADD CONSTRAINT "classes_duration_chk" CHECK ("defaultDurationMinutes" BETWEEN 5 AND 1440);
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_time_chk" CHECK ("endsAt" > "startsAt");
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_capacity_chk" CHECK ("capacity" IS NULL OR "capacity" > 0);
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_cancel_chk" CHECK (("status" = 'CANCELLED') = ("cancelReason" IS NOT NULL));
ALTER TABLE "class_bookings" ADD CONSTRAINT "class_bookings_cancel_chk" CHECK (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL));
ALTER TABLE "class_bookings" ADD CONSTRAINT "class_bookings_attended_chk" CHECK ("attendanceId" IS NULL OR "status" = 'ATTENDED');
