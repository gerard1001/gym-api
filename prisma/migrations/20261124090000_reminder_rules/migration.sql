-- CreateEnum
CREATE TYPE "ReminderTrigger" AS ENUM ('EXPIRING', 'EXPIRED', 'BALANCE_DUE', 'INACTIVE', 'BIRTHDAY', 'RECEIPT', 'WELCOME');

-- CreateTable
CREATE TABLE "reminder_rules" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "trigger" "ReminderTrigger" NOT NULL,
    "days" INTEGER NOT NULL DEFAULT 0,
    "channel" "MessageChannel" NOT NULL DEFAULT 'WHATSAPP',
    "smsFallback" BOOLEAN NOT NULL DEFAULT true,
    "templateKey" VARCHAR(40),
    "templateName" VARCHAR(120),
    "sendHour" INTEGER NOT NULL DEFAULT 9,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastRunOn" DATE,
    "lastSent" INTEGER NOT NULL DEFAULT 0,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reminder_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "reminder_rules_tenantId_trigger_days_channel_key" ON "reminder_rules"("tenantId", "trigger", "days", "channel");

-- AddForeignKey
ALTER TABLE "reminder_rules" ADD CONSTRAINT "reminder_rules_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- Rules ----------
ALTER TABLE "reminder_rules" ADD CONSTRAINT "reminder_rules_days_chk" CHECK ("days" BETWEEN 0 AND 365);
ALTER TABLE "reminder_rules" ADD CONSTRAINT "reminder_rules_hour_chk" CHECK ("sendHour" BETWEEN 0 AND 23);
ALTER TABLE "reminder_rules" ADD CONSTRAINT "reminder_rules_balance_chk" CHECK ("trigger" <> 'BALANCE_DUE' OR "days" >= 1);
ALTER TABLE "reminder_rules" ADD CONSTRAINT "reminder_rules_inactive_chk" CHECK ("trigger" <> 'INACTIVE' OR "days" >= 1);
