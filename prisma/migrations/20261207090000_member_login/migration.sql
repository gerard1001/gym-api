-- CreateTable
CREATE TABLE "member_login_codes" (
    "id" UUID NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "codeHash" VARCHAR(64) NOT NULL,
    "channel" VARCHAR(10) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" TIMESTAMPTZ(3),
    "ip" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_login_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "member_sessions" (
    "id" UUID NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "selectedMemberId" UUID,
    "deviceName" VARCHAR(120),
    "platform" VARCHAR(10),
    "ip" VARCHAR(64),
    "userAgent" VARCHAR(300),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "member_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "member_login_codes_phone_createdAt_idx" ON "member_login_codes"("phone", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "member_sessions_tokenHash_key" ON "member_sessions"("tokenHash");

-- CreateIndex
CREATE INDEX "member_sessions_phone_idx" ON "member_sessions"("phone");


-- ---------- Rules ----------
ALTER TABLE "member_login_codes" ADD CONSTRAINT "member_login_codes_channel_chk" CHECK ("channel" IN ('SMS', 'WHATSAPP'));
ALTER TABLE "member_sessions" ADD CONSTRAINT "member_sessions_platform_chk" CHECK ("platform" IS NULL OR "platform" IN ('ios', 'android', 'web'));
