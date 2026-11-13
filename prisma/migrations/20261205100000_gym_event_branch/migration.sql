-- AddForeignKey
ALTER TABLE "gym_events" ADD CONSTRAINT "gym_events_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

