-- AlterEnum
ALTER TYPE "MessageChannel" ADD VALUE 'PUSH';

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "pushFirst" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "push_devices" (
    "id" UUID NOT NULL,
    "token" VARCHAR(200) NOT NULL,
    "platform" VARCHAR(10) NOT NULL,
    "memberSessionId" UUID,
    "sessionId" UUID,
    "disabledAt" TIMESTAMPTZ(3),
    "lastError" VARCHAR(200),
    "lastSentAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "push_devices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "push_devices_token_key" ON "push_devices"("token");

-- CreateIndex
CREATE INDEX "push_devices_memberSessionId_idx" ON "push_devices"("memberSessionId");

-- CreateIndex
CREATE INDEX "push_devices_sessionId_idx" ON "push_devices"("sessionId");

-- AddForeignKey
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_memberSessionId_fkey" FOREIGN KEY ("memberSessionId") REFERENCES "member_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A device belongs to exactly one session: a member's or a staff member's.
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_one_owner" CHECK (("memberSessionId" IS NULL) <> ("sessionId" IS NULL));
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_platform" CHECK ("platform" IN ('ios', 'android'));
