-- CreateEnum
CREATE TYPE "ChargeKind" AS ENUM ('INSTALMENT', 'RENEWAL', 'UPGRADE', 'CREDITS');

-- CreateEnum
CREATE TYPE "FileKind" AS ENUM ('CLUB_LOGO', 'COACH_PHOTO', 'VENUE_PHOTO', 'PLAYER_PHOTO');

-- CreateEnum
CREATE TYPE "InviteKind" AS ENUM ('MEMBER', 'COACH');

-- CreateEnum
CREATE TYPE "SeatStatus" AS ENUM ('BOOKED', 'ATTENDED', 'MISSED', 'CANCELLED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PaymentType" ADD VALUE 'DEMO_FEE';
ALTER TYPE "PaymentType" ADD VALUE 'RENEWAL';
ALTER TYPE "PaymentType" ADD VALUE 'UPGRADE';

-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "notificationPrefs" JSONB;

-- AlterTable
ALTER TABLE "player_profiles" ADD COLUMN     "heightCm" INTEGER,
ADD COLUMN     "weightKg" INTEGER;

-- AlterTable
ALTER TABLE "consent_verification_requests" ADD COLUMN     "clubId" TEXT,
ADD COLUMN     "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "staffAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "staffCode" TEXT,
ADD COLUMN     "verifiedByAccountId" TEXT;

-- AlterTable
ALTER TABLE "clubs" ADD COLUMN     "acceptsCash" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "upiId" TEXT,
ADD COLUMN     "upiName" TEXT;

-- AlterTable
ALTER TABLE "demo_bookings" ADD COLUMN     "feePaise" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reviewedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "memberships" ADD COLUMN     "currentPeriodEnd" TIMESTAMP(3),
ADD COLUMN     "currentPeriodStart" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "instalments" ADD COLUMN     "creditPaise" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "credits" INTEGER,
ADD COLUMN     "kind" "ChargeKind" NOT NULL DEFAULT 'INSTALMENT',
ADD COLUMN     "label" TEXT,
ADD COLUMN     "periodEnd" TIMESTAMP(3),
ADD COLUMN     "periodStart" TIMESTAMP(3),
ADD COLUMN     "targetPackageId" TEXT;

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "slotStart" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "claimedAt" TIMESTAMP(3),
ADD COLUMN     "clubId" TEXT,
ADD COLUMN     "confirmedByAccountId" TEXT,
ADD COLUMN     "demoBookingId" TEXT,
ADD COLUMN     "note" TEXT,
ADD COLUMN     "reference" TEXT,
ADD COLUMN     "venueId" TEXT;

-- AlterTable
ALTER TABLE "venues" ADD COLUMN     "acceptsCash" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "cancellationHours" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN     "upiId" TEXT,
ADD COLUMN     "upiName" TEXT;

-- AlterTable
ALTER TABLE "venue_blocks" ADD COLUMN     "seriesId" TEXT;

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "customerName" TEXT,
ADD COLUMN     "customerPhone" TEXT,
ADD COLUMN     "note" TEXT,
ADD COLUMN     "payoutPaidAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "invites" (
    "id" TEXT NOT NULL,
    "clubId" TEXT NOT NULL,
    "kind" "InviteKind" NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "batchId" TEXT,
    "packageId" TEXT,
    "coachId" TEXT,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedByAccountId" TEXT,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_resets" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdByAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_resets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "placement_requests" (
    "id" TEXT NOT NULL,
    "clubId" TEXT NOT NULL,
    "playerProfileId" TEXT NOT NULL,
    "note" TEXT,
    "batchId" TEXT,
    "packageId" TEXT,
    "placedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "placement_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "clubId" TEXT,
    "venueId" TEXT,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session_bookings" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "playerProfileId" TEXT NOT NULL,
    "status" "SeatStatus" NOT NULL DEFAULT 'BOOKED',
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "session_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stored_files" (
    "id" TEXT NOT NULL,
    "ownerAccountId" TEXT NOT NULL,
    "kind" "FileKind" NOT NULL,
    "contentType" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stored_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trial_classes" (
    "id" TEXT NOT NULL,
    "playerProfileId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "status" "SeatStatus" NOT NULL DEFAULT 'BOOKED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trial_classes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "invites_clubId_acceptedAt_idx" ON "invites"("clubId" ASC, "acceptedAt" ASC);

-- CreateIndex
CREATE INDEX "invites_phone_idx" ON "invites"("phone" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "invites_tokenHash_key" ON "invites"("tokenHash" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "password_resets_tokenHash_key" ON "password_resets"("tokenHash" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "placement_requests_clubId_playerProfileId_key" ON "placement_requests"("clubId" ASC, "playerProfileId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "reviews_accountId_clubId_key" ON "reviews"("accountId" ASC, "clubId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "reviews_accountId_venueId_key" ON "reviews"("accountId" ASC, "venueId" ASC);

-- CreateIndex
CREATE INDEX "session_bookings_membershipId_idx" ON "session_bookings"("membershipId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "session_bookings_sessionId_playerProfileId_key" ON "session_bookings"("sessionId" ASC, "playerProfileId" ASC);

-- CreateIndex
CREATE INDEX "stored_files_ownerAccountId_idx" ON "stored_files"("ownerAccountId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "trial_classes_playerProfileId_sessionId_key" ON "trial_classes"("playerProfileId" ASC, "sessionId" ASC);

-- CreateIndex
CREATE INDEX "trial_classes_sessionId_idx" ON "trial_classes"("sessionId" ASC);

-- CreateIndex
CREATE INDEX "consent_verification_requests_clubId_status_idx" ON "consent_verification_requests"("clubId" ASC, "status" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "sessions_batchId_slotStart_key" ON "sessions"("batchId" ASC, "slotStart" ASC);

-- CreateIndex
CREATE INDEX "payments_clubId_status_idx" ON "payments"("clubId" ASC, "status" ASC);

-- CreateIndex
CREATE INDEX "payments_venueId_status_idx" ON "payments"("venueId" ASC, "status" ASC);

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "clubs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_demoBookingId_fkey" FOREIGN KEY ("demoBookingId") REFERENCES "demo_bookings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "placement_requests" ADD CONSTRAINT "placement_requests_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "placement_requests" ADD CONSTRAINT "placement_requests_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "clubs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "placement_requests" ADD CONSTRAINT "placement_requests_playerProfileId_fkey" FOREIGN KEY ("playerProfileId") REFERENCES "player_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "clubs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "venues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_bookings" ADD CONSTRAINT "session_bookings_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_bookings" ADD CONSTRAINT "session_bookings_playerProfileId_fkey" FOREIGN KEY ("playerProfileId") REFERENCES "player_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_bookings" ADD CONSTRAINT "session_bookings_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_ownerAccountId_fkey" FOREIGN KEY ("ownerAccountId") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trial_classes" ADD CONSTRAINT "trial_classes_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trial_classes" ADD CONSTRAINT "trial_classes_playerProfileId_fkey" FOREIGN KEY ("playerProfileId") REFERENCES "player_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trial_classes" ADD CONSTRAINT "trial_classes_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

