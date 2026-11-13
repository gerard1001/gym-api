-- AlterTable
ALTER TABLE "payment_claims" ADD COLUMN     "payerName" VARCHAR(80),
ADD COLUMN     "payerPhone" VARCHAR(20),
ALTER COLUMN "reference" DROP NOT NULL;


-- ---------- Rules ----------
-- Staff need something to match: the transaction ID, or the sender's number.
ALTER TABLE "payment_claims" ADD CONSTRAINT "payment_claims_traceable_chk" CHECK ("reference" IS NOT NULL OR "payerPhone" IS NOT NULL);
