-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('TODO', 'IN_PROGRESS', 'BLOCKED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TaskPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "TaskRepeat" AS ENUM ('NONE', 'DAILY', 'WEEKLY', 'MONTHLY');

-- CreateTable
CREATE TABLE "tasks" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "branchId" UUID,
    "title" VARCHAR(180) NOT NULL,
    "description" TEXT,
    "assignedToId" UUID,
    "createdById" UUID,
    "status" "TaskStatus" NOT NULL DEFAULT 'TODO',
    "priority" "TaskPriority" NOT NULL DEFAULT 'NORMAL',
    "dueDate" DATE,
    "repeat" "TaskRepeat" NOT NULL DEFAULT 'NONE',
    "memberId" UUID,
    "equipmentId" UUID,
    "blockedReason" TEXT,
    "completedAt" TIMESTAMPTZ(3),
    "completedById" UUID,
    "completionNote" TEXT,
    "cancelReason" TEXT,
    "previousTaskId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tasks_previousTaskId_key" ON "tasks"("previousTaskId");

-- CreateIndex
CREATE INDEX "tasks_tenantId_status_dueDate_idx" ON "tasks"("tenantId", "status", "dueDate");

-- CreateIndex
CREATE INDEX "tasks_tenantId_assignedToId_status_idx" ON "tasks"("tenantId", "assignedToId", "status");

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "staff_memberships"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_equipmentId_fkey" FOREIGN KEY ("equipmentId") REFERENCES "equipment"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------- Rules ----------
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_completed_chk" CHECK (("status" = 'COMPLETED') = ("completedAt" IS NOT NULL));
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_cancel_chk" CHECK (("status" = 'CANCELLED') = ("cancelReason" IS NOT NULL));
-- A repeating task needs a due date to know when the next one is.
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_repeat_chk" CHECK ("repeat" = 'NONE' OR "dueDate" IS NOT NULL);
