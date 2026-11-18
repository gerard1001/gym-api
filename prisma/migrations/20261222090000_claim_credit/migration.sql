-- AlterTable
ALTER TABLE "payment_claims" ADD COLUMN     "creditToUse" INTEGER;


ALTER TABLE "payment_claims" ADD CONSTRAINT "payment_claims_credit_to_use_check" CHECK ("creditToUse" IS NULL OR ("creditToUse" > 0 AND "kind" = 'RENEW'));
