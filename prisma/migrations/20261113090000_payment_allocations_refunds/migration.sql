-- Section 5: payments, allocations and refunds.
-- Payments now record who paid (member OR billing account); what they pay for lives in
-- payment_allocations; refunds move to payment_refunds. Legacy payments.subscriptionId,
-- payments.refundOfId and payments.type are backfilled and then dropped.

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('REQUESTED', 'REJECTED', 'COMPLETED');

-- ---------- New tables ----------
CREATE TABLE "payment_allocations" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "payment_refunds" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "refundNumber" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
    "method" "PaymentMethod" NOT NULL,
    "reference" TEXT,
    "reason" TEXT NOT NULL,
    "requestedById" UUID NOT NULL,
    "decidedById" UUID,
    "decidedAt" TIMESTAMPTZ(3),
    "decisionNote" TEXT,
    "refundedAt" TIMESTAMPTZ(3),
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_refunds_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "payment_refund_allocations" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "refundId" UUID NOT NULL,
    "paymentAllocationId" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_refund_allocations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "payment_allocations_tenantId_subscriptionId_idx" ON "payment_allocations"("tenantId", "subscriptionId");
CREATE UNIQUE INDEX "payment_allocations_tenantId_id_key" ON "payment_allocations"("tenantId", "id");
CREATE UNIQUE INDEX "payment_allocations_paymentId_subscriptionId_key" ON "payment_allocations"("paymentId", "subscriptionId");
CREATE INDEX "payment_refunds_tenantId_paymentId_idx" ON "payment_refunds"("tenantId", "paymentId");
CREATE INDEX "payment_refunds_tenantId_status_idx" ON "payment_refunds"("tenantId", "status");
CREATE INDEX "payment_refunds_tenantId_refundedAt_idx" ON "payment_refunds"("tenantId", "refundedAt");
CREATE UNIQUE INDEX "payment_refunds_tenantId_id_key" ON "payment_refunds"("tenantId", "id");
CREATE UNIQUE INDEX "payment_refunds_tenantId_refundNumber_key" ON "payment_refunds"("tenantId", "refundNumber");
CREATE UNIQUE INDEX "payment_refunds_tenantId_idempotencyKey_key" ON "payment_refunds"("tenantId", "idempotencyKey");
CREATE INDEX "payment_refund_allocations_tenantId_paymentAllocationId_idx" ON "payment_refund_allocations"("tenantId", "paymentAllocationId");
CREATE UNIQUE INDEX "payment_refund_allocations_refundId_paymentAllocationId_key" ON "payment_refund_allocations"("refundId", "paymentAllocationId");

-- ---------- Payments: payer columns ----------
ALTER TABLE "payments"
  ADD COLUMN "billingAccountId" UUID,
  ADD COLUMN "branchId" UUID,
  ADD COLUMN "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ALTER COLUMN "memberId" DROP NOT NULL;
UPDATE "payments" SET "updatedAt" = COALESCE("reversedAt", "createdAt");
ALTER TABLE "payments" ALTER COLUMN "updatedAt" DROP DEFAULT;

CREATE UNIQUE INDEX "payments_tenantId_id_key" ON "payments"("tenantId", "id");
CREATE INDEX "payments_tenantId_billingAccountId_idx" ON "payments"("tenantId", "billingAccountId");

-- Branch: where the membership was sold, else the member's home branch.
UPDATE "payments" p SET "branchId" = m."branchId" FROM "members" m WHERE m.id = p."memberId";
UPDATE "payments" p SET "branchId" = s."branchId"
FROM "subscriptions" s WHERE s.id = p."subscriptionId" AND s."branchId" IS NOT NULL;

-- Payments for memberships billed to an account were made on the account's behalf.
UPDATE "payments" p SET "billingAccountId" = s."billingAccountId", "memberId" = NULL
FROM "subscriptions" s
WHERE s.id = p."subscriptionId" AND s."billingAccountId" IS NOT NULL AND p.type = 'PAYMENT';

-- ---------- Backfill allocations from the legacy direct link ----------
-- Payments linked to a cancelled membership become unallocated credit (cancel releases allocations).
INSERT INTO "payment_allocations" ("id", "tenantId", "paymentId", "subscriptionId", "amount", "createdById", "createdAt", "updatedAt")
SELECT gen_random_uuid(), p."tenantId", p.id, p."subscriptionId", p.amount, p."recordedById", p."createdAt", p."createdAt"
FROM "payments" p JOIN "subscriptions" s ON s.id = p."subscriptionId"
WHERE p.type = 'PAYMENT' AND s.status <> 'CANCELLED';

-- ---------- Legacy refund rows → payment_refunds ----------
INSERT INTO "payment_refunds" ("id", "tenantId", "paymentId", "refundNumber", "amount", "status", "method", "reason",
  "requestedById", "decidedById", "decidedAt", "decisionNote", "refundedAt", "createdAt", "updatedAt")
SELECT r.id, r."tenantId", r."refundOfId", r."receiptNumber", r.amount,
  CASE WHEN r.status = 'COMPLETED' THEN 'COMPLETED'::"RefundStatus" ELSE 'REJECTED'::"RefundStatus" END,
  r.method, COALESCE(NULLIF(r.notes, ''), 'Refund'), r."recordedById", COALESCE(r."reversedById", r."recordedById"),
  COALESCE(r."reversedAt", r."createdAt"), r."reversalReason",
  CASE WHEN r.status = 'COMPLETED' THEN r."paidAt" END, r."createdAt", COALESCE(r."reversedAt", r."createdAt")
FROM "payments" r
WHERE r.type = 'REFUND' AND r."refundOfId" IS NOT NULL;

-- Completed legacy refunds came out of the membership the original payment was linked to.
INSERT INTO "payment_refund_allocations" ("id", "tenantId", "refundId", "paymentAllocationId", "amount", "createdAt", "updatedAt")
SELECT gen_random_uuid(), rf."tenantId", rf.id, a.id, LEAST(rf.amount, a.amount), rf."createdAt", rf."createdAt"
FROM "payment_refunds" rf JOIN "payment_allocations" a ON a."paymentId" = rf."paymentId"
WHERE rf.status = 'COMPLETED';

DELETE FROM "payments" WHERE type = 'REFUND';

-- Refund numbers continue the receipt sequence they used before.
UPDATE "tenants" t SET "refundSeq" = GREATEST(t."refundSeq", (SELECT count(*) FROM "payment_refunds" r WHERE r."tenantId" = t.id));

-- ---------- Drop legacy columns ----------
ALTER TABLE "payments" DROP CONSTRAINT "payments_memberId_fkey";
ALTER TABLE "payments" DROP CONSTRAINT "payments_subscriptionId_fkey";
DROP INDEX "payments_tenantId_subscriptionId_idx";
ALTER TABLE "payments" DROP COLUMN "refundOfId", DROP COLUMN "subscriptionId", DROP COLUMN "type";
DROP TYPE "PaymentType";

-- ---------- Foreign keys ----------
ALTER TABLE "payments" ADD CONSTRAINT "payments_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payments" ADD CONSTRAINT "payments_billingAccountId_fkey" FOREIGN KEY ("billingAccountId") REFERENCES "billing_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payments" ADD CONSTRAINT "payments_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_tenantId_paymentId_fkey" FOREIGN KEY ("tenantId", "paymentId") REFERENCES "payments"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "subscriptions"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_tenantId_paymentId_fkey" FOREIGN KEY ("tenantId", "paymentId") REFERENCES "payments"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_refund_allocations" ADD CONSTRAINT "payment_refund_allocations_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_refund_allocations" ADD CONSTRAINT "payment_refund_allocations_tenantId_refundId_fkey" FOREIGN KEY ("tenantId", "refundId") REFERENCES "payment_refunds"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_refund_allocations" ADD CONSTRAINT "payment_refund_allocations_tenantId_paymentAllocationId_fkey" FOREIGN KEY ("tenantId", "paymentAllocationId") REFERENCES "payment_allocations"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- Recompute the amountPaid cache ----------
UPDATE "subscriptions" s SET "amountPaid" = COALESCE((
  SELECT SUM(a.amount) - COALESCE(SUM(ra.refunded), 0)
  FROM "payment_allocations" a
  JOIN "payments" p ON p.id = a."paymentId" AND p.status = 'COMPLETED'
  LEFT JOIN (
    SELECT x."paymentAllocationId", SUM(x.amount) AS refunded
    FROM "payment_refund_allocations" x JOIN "payment_refunds" r ON r.id = x."refundId" AND r.status = 'COMPLETED'
    GROUP BY 1
  ) ra ON ra."paymentAllocationId" = a.id
  WHERE a."subscriptionId" = s.id
), 0);

-- ---------- Rules ----------
ALTER TABLE "payments" ADD CONSTRAINT "payments_payer_chk" CHECK (num_nonnulls("memberId", "billingAccountId") = 1);
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_chk" CHECK ("amount" > 0);
ALTER TABLE "payments" ADD CONSTRAINT "payments_reversal_chk" CHECK (("status" = 'REVERSED') = ("reversedAt" IS NOT NULL));
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_amount_chk" CHECK ("amount" > 0);
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_amount_chk" CHECK ("amount" > 0);
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_completed_chk" CHECK (("status" = 'COMPLETED') = ("refundedAt" IS NOT NULL));
ALTER TABLE "payment_refund_allocations" ADD CONSTRAINT "payment_refund_allocations_amount_chk" CHECK ("amount" > 0);
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_amount_paid_chk" CHECK ("amountPaid" >= 0);

-- A payment can never hand out more than it took in. Checked at commit (deferred), so a
-- transaction may move money between allocations freely. The service checks first under row
-- locks; this is the safety net.
--   refunds:    completed + requested refunds <= amount
--   allocation: allocated (net of refunds taken from allocations) + completed refunds <= amount
CREATE FUNCTION payment_within_amount() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pid uuid;
  total int;
  refunds bigint;
  allocated bigint;
  taken bigint;
BEGIN
  IF TG_TABLE_NAME = 'payment_refund_allocations' THEN
    SELECT r."paymentId" INTO pid FROM "payment_refunds" r WHERE r.id = NEW."refundId";
  ELSE
    pid := NEW."paymentId";
  END IF;
  SELECT amount INTO total FROM "payments" WHERE id = pid;
  SELECT COALESCE(SUM(amount) FILTER (WHERE status IN ('REQUESTED', 'COMPLETED')), 0) INTO refunds
    FROM "payment_refunds" WHERE "paymentId" = pid;
  SELECT COALESCE(SUM(amount), 0) INTO allocated FROM "payment_allocations" WHERE "paymentId" = pid;
  SELECT COALESCE(SUM(x.amount), 0) INTO taken
    FROM "payment_refund_allocations" x JOIN "payment_refunds" r ON r.id = x."refundId"
    WHERE r."paymentId" = pid AND r.status = 'COMPLETED';
  IF refunds > total OR allocated - taken
       + COALESCE((SELECT SUM(amount) FROM "payment_refunds" WHERE "paymentId" = pid AND status = 'COMPLETED'), 0) > total THEN
    RAISE EXCEPTION 'new row for relation "%" violates check constraint "payment_within_amount"', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', DETAIL = format('payment %s: amount %s, refunds %s, allocated %s, taken back %s', pid, total, refunds, allocated, taken);
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER payment_allocations_within_amount AFTER INSERT OR UPDATE ON "payment_allocations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_within_amount();
CREATE CONSTRAINT TRIGGER payment_refunds_within_amount AFTER INSERT OR UPDATE ON "payment_refunds"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_within_amount();
CREATE CONSTRAINT TRIGGER payment_refund_allocations_within_amount AFTER INSERT OR UPDATE ON "payment_refund_allocations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_within_amount();
