-- CreateTable
CREATE TABLE "gym_events" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "description" TEXT NOT NULL,
    "location" VARCHAR(200),
    "branchId" UUID,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "coverPath" TEXT,
    "capacity" INTEGER,
    "price" INTEGER NOT NULL DEFAULT 0,
    "signupDeadline" TIMESTAMPTZ(3),
    "maxGuests" INTEGER NOT NULL DEFAULT 0,
    "visibility" VARCHAR(10) NOT NULL DEFAULT 'PUBLIC',
    "status" VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
    "cancelReason" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "gym_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_signups" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "eventId" UUID NOT NULL,
    "memberId" UUID,
    "name" VARCHAR(150) NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "email" VARCHAR(200),
    "guests" INTEGER NOT NULL DEFAULT 0,
    "note" VARCHAR(500),
    "status" VARCHAR(12) NOT NULL,
    "source" VARCHAR(10) NOT NULL,
    "cancelHash" VARCHAR(64),
    "cancelledAt" TIMESTAMPTZ(3),
    "ip" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "event_signups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gym_events_tenantId_status_startsAt_idx" ON "gym_events"("tenantId", "status", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "event_signups_cancelHash_key" ON "event_signups"("cancelHash");

-- CreateIndex
CREATE INDEX "event_signups_eventId_status_createdAt_idx" ON "event_signups"("eventId", "status", "createdAt");

-- AddForeignKey
ALTER TABLE "gym_events" ADD CONSTRAINT "gym_events_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "gym_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------- Rules ----------
ALTER TABLE "gym_events" ADD CONSTRAINT "gym_events_status_chk" CHECK ("status" IN ('DRAFT', 'PUBLISHED', 'CANCELLED'));
ALTER TABLE "gym_events" ADD CONSTRAINT "gym_events_visibility_chk" CHECK ("visibility" IN ('PUBLIC', 'MEMBERS'));
ALTER TABLE "gym_events" ADD CONSTRAINT "gym_events_time_chk" CHECK ("endsAt" > "startsAt");
ALTER TABLE "gym_events" ADD CONSTRAINT "gym_events_numbers_chk" CHECK (("capacity" IS NULL OR "capacity" >= 1) AND "price" >= 0 AND "maxGuests" BETWEEN 0 AND 10);
ALTER TABLE "gym_events" ADD CONSTRAINT "gym_events_cancel_chk" CHECK (("status" = 'CANCELLED') = ("cancelReason" IS NOT NULL));
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_status_chk" CHECK ("status" IN ('CONFIRMED', 'WAITLISTED', 'CANCELLED', 'ATTENDED', 'NO_SHOW'));
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_source_chk" CHECK ("source" IN ('PUBLIC', 'MEMBER', 'STAFF'));
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_guests_chk" CHECK ("guests" BETWEEN 0 AND 10);
-- One live sign-up per phone per event (cancelled ones can sign up again).
CREATE UNIQUE INDEX "event_signups_phone_once" ON "event_signups" ("eventId", "phone") WHERE "status" <> 'CANCELLED';
