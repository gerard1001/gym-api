-- CreateTable
CREATE TABLE "message_templates" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "key" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "body" TEXT NOT NULL,
    "purpose" "MessagePurpose" NOT NULL DEFAULT 'UTILITY',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "whatsappContentSid" VARCHAR(64),
    "whatsappVariables" JSONB,
    "updatedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "message_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "message_templates_tenantId_key_idx" ON "message_templates"("tenantId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "message_templates_tenantId_key_name_key" ON "message_templates"("tenantId", "key", "name");

-- AddForeignKey
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One override per built-in message (custom templates are told apart by name).
CREATE UNIQUE INDEX "message_templates_builtin_once" ON "message_templates" ("tenantId", "key") WHERE "key" <> 'CUSTOM';
