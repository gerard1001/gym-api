-- AlterTable
ALTER TABLE "subscriptions" ADD COLUMN     "isStacked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "stackReason" TEXT;


-- A stacked membership always says why it was sold on top of another.
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_stack_chk" CHECK (NOT "isStacked" OR "stackReason" IS NOT NULL);
