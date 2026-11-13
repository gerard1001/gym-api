-- Archiving a class now cancels its upcoming sessions. Do the same for classes archived before.
UPDATE "class_bookings" SET "status" = 'CANCELLED', "cancelledAt" = now()
WHERE "status" IN ('BOOKED', 'WAITLISTED')
  AND "sessionId" IN (
    SELECT s.id FROM "class_sessions" s JOIN "classes" c ON c.id = s."classId"
    WHERE c.status = 'ARCHIVED' AND s.status = 'SCHEDULED' AND s."startsAt" >= now());

UPDATE "class_sessions" s SET "status" = 'CANCELLED', "cancelReason" = 'Class archived'
FROM "classes" c
WHERE c.id = s."classId" AND c.status = 'ARCHIVED' AND s.status = 'SCHEDULED' AND s."startsAt" >= now();
