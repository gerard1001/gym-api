-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "checkInGraceMinutes" INTEGER NOT NULL DEFAULT 15,
ADD COLUMN     "checkInOutsideHours" "DoorPolicy" NOT NULL DEFAULT 'WARN';


ALTER TABLE "tenants" ADD CONSTRAINT "tenants_checkin_grace_chk" CHECK ("checkInGraceMinutes" BETWEEN 0 AND 180);
