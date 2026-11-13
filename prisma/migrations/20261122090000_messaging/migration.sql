-- CreateEnum
CREATE TYPE "MessageChannel" AS ENUM ('WHATSAPP', 'SMS');

-- CreateEnum
CREATE TYPE "MessagePurpose" AS ENUM ('UTILITY', 'MARKETING');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'UNDELIVERED', 'SKIPPED');

-- CreateTable
CREATE TABLE "member_consents" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "utility" BOOLEAN NOT NULL DEFAULT true,
    "marketing" BOOLEAN NOT NULL DEFAULT false,
    "source" VARCHAR(40) NOT NULL,
    "updatedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "member_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbound_messages" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "memberId" UUID,
    "channel" "MessageChannel" NOT NULL,
    "purpose" "MessagePurpose" NOT NULL DEFAULT 'UTILITY',
    "to" VARCHAR(32) NOT NULL,
    "body" TEXT,
    "contentSid" VARCHAR(64),
    "variables" JSONB,
    "kind" VARCHAR(80) NOT NULL DEFAULT 'manual',
    "status" "MessageStatus" NOT NULL DEFAULT 'QUEUED',
    "provider" VARCHAR(20) NOT NULL,
    "providerId" VARCHAR(64),
    "errorCode" VARCHAR(40),
    "errorMessage" TEXT,
    "idempotencyKey" VARCHAR(200),
    "sentById" UUID,
    "sentAt" TIMESTAMPTZ(3),
    "deliveredAt" TIMESTAMPTZ(3),
    "readAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "outbound_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "member_consents_tenantId_memberId_idx" ON "member_consents"("tenantId", "memberId");

-- CreateIndex
CREATE UNIQUE INDEX "member_consents_memberId_channel_key" ON "member_consents"("memberId", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "outbound_messages_providerId_key" ON "outbound_messages"("providerId");

-- CreateIndex
CREATE INDEX "outbound_messages_tenantId_createdAt_idx" ON "outbound_messages"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "outbound_messages_tenantId_memberId_createdAt_idx" ON "outbound_messages"("tenantId", "memberId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "outbound_messages_tenantId_idempotencyKey_key" ON "outbound_messages"("tenantId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "member_consents" ADD CONSTRAINT "member_consents_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_consents" ADD CONSTRAINT "member_consents_tenantId_memberId_fkey" FOREIGN KEY ("tenantId", "memberId") REFERENCES "members"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------- Rules ----------
-- Something to send: text or a template.
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_content_chk" CHECK ("body" IS NOT NULL OR "contentSid" IS NOT NULL);
-- Templates are a WhatsApp thing.
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_template_chk" CHECK ("contentSid" IS NULL OR "channel" = 'WHATSAPP');
