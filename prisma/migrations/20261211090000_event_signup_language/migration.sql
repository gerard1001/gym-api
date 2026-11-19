-- AlterTable
ALTER TABLE "event_signups" ADD COLUMN     "language" VARCHAR(5);


ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_language" CHECK ("language" IS NULL OR "language" IN ('en', 'rw', 'fr', 'sw'));
