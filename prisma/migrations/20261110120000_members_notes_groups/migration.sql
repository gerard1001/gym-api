-- Section 2: members (home branch, notes timeline, groups, member-user links).

-- CreateEnum
CREATE TYPE "GroupType" AS ENUM ('FAMILY', 'COMPANY', 'SCHOOL', 'CLUB', 'OTHER');

-- CreateEnum
CREATE TYPE "GroupStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "MemberLinkStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- AlterTable
ALTER TABLE "members" ADD COLUMN     "branchId" UUID;

-- CreateTable
CREATE TABLE "member_notes" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "authorUserId" UUID,
    "note" TEXT NOT NULL,
    "isPrivate" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "member_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "member_groups" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "groupType" "GroupType" NOT NULL DEFAULT 'OTHER',
    "description" TEXT,
    "contactName" VARCHAR(180),
    "contactPhone" TEXT,
    "status" "GroupStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "member_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "group_members" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "joinedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "group_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "member_user_links" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "status" "MemberLinkStatus" NOT NULL DEFAULT 'ACTIVE',
    "linkedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "member_user_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "member_notes_tenantId_memberId_createdAt_idx" ON "member_notes"("tenantId", "memberId", "createdAt");

-- CreateIndex
CREATE INDEX "member_groups_tenantId_status_idx" ON "member_groups"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "member_groups_tenantId_id_key" ON "member_groups"("tenantId", "id");

-- CreateIndex
CREATE INDEX "group_members_tenantId_memberId_idx" ON "group_members"("tenantId", "memberId");

-- CreateIndex
CREATE UNIQUE INDEX "group_members_tenantId_groupId_memberId_key" ON "group_members"("tenantId", "groupId", "memberId");

-- CreateIndex
CREATE INDEX "member_user_links_userId_idx" ON "member_user_links"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "member_user_links_tenantId_memberId_userId_key" ON "member_user_links"("tenantId", "memberId", "userId");

-- CreateIndex
CREATE INDEX "members_tenantId_branchId_idx" ON "members"("tenantId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "members_tenantId_id_key" ON "members"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "members" ADD CONSTRAINT "members_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_notes" ADD CONSTRAINT "member_notes_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_notes" ADD CONSTRAINT "member_notes_tenantId_memberId_fkey" FOREIGN KEY ("tenantId", "memberId") REFERENCES "members"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_groups" ADD CONSTRAINT "member_groups_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_tenantId_groupId_fkey" FOREIGN KEY ("tenantId", "groupId") REFERENCES "member_groups"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_tenantId_memberId_fkey" FOREIGN KEY ("tenantId", "memberId") REFERENCES "members"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_user_links" ADD CONSTRAINT "member_user_links_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_user_links" ADD CONSTRAINT "member_user_links_tenantId_memberId_fkey" FOREIGN KEY ("tenantId", "memberId") REFERENCES "members"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_user_links" ADD CONSTRAINT "member_user_links_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- Hand-written: rules Prisma cannot express ----------
ALTER TABLE "member_notes"
  ADD CONSTRAINT "member_notes_note_check" CHECK (length(btrim("note")) > 0);

ALTER TABLE "group_members"
  ADD CONSTRAINT "group_members_dates_check" CHECK ("leftAt" IS NULL OR "leftAt" >= "joinedAt");

-- ---------- Backfill: existing members get their gym's first active branch ----------
UPDATE "members" m
SET "branchId" = b."id"
FROM (
  SELECT DISTINCT ON ("tenantId") "id", "tenantId"
  FROM "branches"
  WHERE "status" = 'ACTIVE'
  ORDER BY "tenantId", "createdAt" ASC
) b
WHERE m."tenantId" = b."tenantId" AND m."branchId" IS NULL;
