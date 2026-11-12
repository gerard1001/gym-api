-- AlterTable
ALTER TABLE "outbound_messages" ADD COLUMN     "mediaUrl" TEXT;

-- CreateTable
CREATE TABLE "message_media" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "token" VARCHAR(64) NOT NULL,
    "contentType" VARCHAR(60) NOT NULL,
    "data" BYTEA NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "fetchCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_media_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "message_media_token_key" ON "message_media"("token");

-- CreateIndex
CREATE INDEX "message_media_expiresAt_idx" ON "message_media"("expiresAt");

-- AddForeignKey
ALTER TABLE "message_media" ADD CONSTRAINT "message_media_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

