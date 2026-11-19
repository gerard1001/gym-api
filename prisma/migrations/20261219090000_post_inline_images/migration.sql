-- AlterTable
ALTER TABLE "gym_posts" ADD COLUMN     "inlineImagePaths" TEXT[] DEFAULT ARRAY[]::TEXT[];

