-- DropIndex
DROP INDEX "message_templates_tenantId_key_name_key";

-- AlterTable
ALTER TABLE "members" ADD COLUMN     "language" VARCHAR(5);

-- AlterTable
ALTER TABLE "message_templates" ADD COLUMN     "language" VARCHAR(5) NOT NULL DEFAULT 'en';

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "defaultLanguage" VARCHAR(5) NOT NULL DEFAULT 'en';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "language" VARCHAR(5);

-- CreateIndex
CREATE UNIQUE INDEX "message_templates_tenantId_key_name_language_key" ON "message_templates"("tenantId", "key", "name", "language");


ALTER TABLE "tenants" ADD CONSTRAINT "tenants_default_language" CHECK ("defaultLanguage" IN ('en', 'rw', 'fr', 'sw'));
ALTER TABLE "members" ADD CONSTRAINT "members_language" CHECK ("language" IS NULL OR "language" IN ('en', 'rw', 'fr', 'sw'));
ALTER TABLE "users" ADD CONSTRAINT "users_language" CHECK ("language" IS NULL OR "language" IN ('en', 'rw', 'fr', 'sw'));
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_language" CHECK ("language" IN ('en', 'rw', 'fr', 'sw'));
