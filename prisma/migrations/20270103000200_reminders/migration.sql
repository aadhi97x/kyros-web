-- AlterTable
ALTER TABLE "demo_bookings" ADD COLUMN     "remindedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "instalments" ADD COLUMN     "remindedStage" INTEGER;

-- AlterTable
ALTER TABLE "session_bookings" ADD COLUMN     "walkIn" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "remindedAt" TIMESTAMP(3);

