-- CreateTable
CREATE TABLE "tenant_slug_aliases" (
    "slug" VARCHAR(80) NOT NULL,
    "tenantId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_slug_aliases_pkey" PRIMARY KEY ("slug")
);

-- CreateIndex
CREATE INDEX "tenant_slug_aliases_tenantId_idx" ON "tenant_slug_aliases"("tenantId");

-- AddForeignKey
ALTER TABLE "tenant_slug_aliases" ADD CONSTRAINT "tenant_slug_aliases_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

