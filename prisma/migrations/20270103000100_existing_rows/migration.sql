-- AlterTable
ALTER TABLE "bookings" DROP COLUMN "payoutPaidAt";

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "settledWithPayeeAt" TIMESTAMP(3);


-- ---------------------------------------------------------------------------
-- Existing rows
-- ---------------------------------------------------------------------------

UPDATE "payments" p SET "clubId" = b."clubId"
  FROM "memberships" m JOIN "batches" b ON b."id" = m."batchId"
 WHERE p."membershipId" = m."id";

UPDATE "payments" p SET "venueId" = b."venueId"
  FROM "bookings" b WHERE p."bookingId" = b."id";

-- Roll each monthly or term membership forward to the stretch that covers today.
UPDATE "memberships" m
   SET "currentPeriodStart" = s.period_start,
       "currentPeriodEnd" = s.period_start + make_interval(months => s.months)
  FROM (
    SELECT m2."id", x.months,
           m2."startDate" + make_interval(months => x.months * GREATEST(0, FLOOR(
             (EXTRACT(YEAR FROM age(now(), m2."startDate")) * 12
              + EXTRACT(MONTH FROM age(now(), m2."startDate"))) / x.months))::int) AS period_start
      FROM "memberships" m2
      JOIN "packages" p ON p."id" = m2."packageId"
      CROSS JOIN LATERAL (
        SELECT CASE WHEN p."billingType" = 'TERM' THEN COALESCE(p."termMonths", 3) ELSE 1 END AS months
      ) x
     WHERE m2."startDate" IS NOT NULL AND p."billingType" IN ('MONTHLY', 'TERM')
  ) s
 WHERE m."id" = s."id";

-- The counter must match the places really taken.
UPDATE "batches" b SET "activeCount" = (
  SELECT COUNT(*) FROM "memberships" m
   WHERE m."batchId" = b."id"
     AND m."status" IN ('ACTIVE', 'PAUSED', 'PENDING_PAYMENT', 'PENDING_APPROVAL')
);

-- So the weekly timetable recognises sessions that already exist.
UPDATE "sessions" s SET "slotStart" = s."startsAt"
 WHERE NOT EXISTS (
   SELECT 1 FROM "sessions" o
    WHERE o."batchId" = s."batchId" AND o."startsAt" = s."startsAt" AND o."id" < s."id"
 );
