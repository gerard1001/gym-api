-- AlterTable
ALTER TABLE "staff_profiles" ADD COLUMN     "photoPath" TEXT,
ADD COLUMN     "publicBio" VARCHAR(500),
ADD COLUMN     "showOnPage" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "specialties" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "activities" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "amenities" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "brandColor" VARCHAR(7),
ADD COLUMN     "socialLinks" JSONB;

-- CreateTable
CREATE TABLE "gym_images" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "caption" VARCHAR(160),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gym_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gym_posts" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "body" TEXT NOT NULL,
    "imagePaths" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "visibility" VARCHAR(10) NOT NULL DEFAULT 'PUBLIC',
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "publishAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "authorId" UUID,
    "hiddenAt" TIMESTAMPTZ(3),
    "hiddenReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "gym_posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gym_post_reports" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "postId" UUID NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "ip" VARCHAR(64),
    "resolvedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gym_post_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gym_images_tenantId_sortOrder_idx" ON "gym_images"("tenantId", "sortOrder");

-- CreateIndex
CREATE INDEX "gym_posts_tenantId_publishAt_idx" ON "gym_posts"("tenantId", "publishAt");

-- CreateIndex
CREATE INDEX "gym_post_reports_resolvedAt_createdAt_idx" ON "gym_post_reports"("resolvedAt", "createdAt");

-- AddForeignKey
ALTER TABLE "gym_images" ADD CONSTRAINT "gym_images_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gym_posts" ADD CONSTRAINT "gym_posts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gym_post_reports" ADD CONSTRAINT "gym_post_reports_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gym_post_reports" ADD CONSTRAINT "gym_post_reports_postId_fkey" FOREIGN KEY ("postId") REFERENCES "gym_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------- Rules ----------
ALTER TABLE "gym_posts" ADD CONSTRAINT "gym_posts_visibility_chk" CHECK ("visibility" IN ('PUBLIC', 'MEMBERS'));
ALTER TABLE "gym_posts" ADD CONSTRAINT "gym_posts_expiry_chk" CHECK ("expiresAt" IS NULL OR "publishAt" IS NULL OR "expiresAt" > "publishAt");
ALTER TABLE "gym_posts" ADD CONSTRAINT "gym_posts_images_chk" CHECK (cardinality("imagePaths") <= 4);
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_brand_color_chk" CHECK ("brandColor" IS NULL OR "brandColor" ~ '^#[0-9a-fA-F]{6}$');
