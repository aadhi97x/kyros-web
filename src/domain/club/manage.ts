/** Setting a club up and running it: everything only the owner may change. */

import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { audit, type AuditAction, type AuditContext } from '@/lib/audit';
import { deleteStored } from '@/lib/files';
import { DAY_MS } from '@/lib/ist';
import { assertClubOwner } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import {
  applyConfigPatch,
  assertBuildSupported,
  defaultClubConfig,
  parseClubConfig,
  serialiseClubConfig,
  type ClubConfigPatch,
} from '../config/engine';
import { syncBatchThread } from '../chat/service';
import { planSessions } from '../schedule/service';

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => value || null);

const upiId = text(100).refine(
  (value) => !value || /^[\w.-]{2,}@[a-zA-Z][\w.-]+$/.test(value),
  'That does not look like a UPI ID, such as name@bank.',
);

const record = (
  actor: Actor,
  action: AuditAction,
  entityType: string,
  entityId: string,
  metadata?: Record<string, unknown>,
  context?: AuditContext,
) => audit({ action, entityType, entityId, actorAccountId: actor.accountId, metadata, context });

// ---------------------------------------------------------------------------
// The club
// ---------------------------------------------------------------------------

export const clubSchema = z.object({
  name: z.string().trim().min(2, 'Enter the club’s name.').max(120),
  description: text(2000),
  contactEmail: text(200).refine((value) => !value || z.email().safeParse(value).success, 'Check the email address.'),
  contactPhone: text(20),
  registrationNumber: text(60),
  gstin: text(20),
});

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'club'
  );
}

export async function createClub(
  actor: Actor,
  input: z.infer<typeof clubSchema>,
  context?: AuditContext,
) {
  const base = slugify(input.name);
  let slug = base;
  for (let n = 2; await prisma.club.count({ where: { slug } }); n += 1) slug = `${base}-${n}`;

  const club = await prisma.$transaction(async (tx) => {
    const created = await tx.club.create({
      data: {
        ...input,
        slug,
        ownerAccountId: actor.accountId,
        config: serialiseClubConfig(defaultClubConfig()) as Prisma.InputJsonObject,
      },
    });
    // The main role only; the others held are kept (see `rolesOf`).
    await tx.account.updateMany({
      where: { id: actor.accountId, role: { not: 'PLATFORM_ADMIN' } },
      data: { role: 'CLUB_OWNER' },
    });
    return created;
  });
  await record(actor, 'club.created', 'Club', club.id, { name: club.name }, context);
  return club;
}

export async function updateClub(
  actor: Actor,
  clubId: string,
  input: Partial<z.infer<typeof clubSchema>> & { logoUrl?: string | null },
): Promise<void> {
  assertClubOwner(actor, clubId);
  const before = await prisma.club.findUniqueOrThrow({ where: { id: clubId } });
  await prisma.club.update({ where: { id: clubId }, data: input });
  if (input.logoUrl !== undefined && before.logoUrl !== input.logoUrl) await deleteStored(before.logoUrl);
  await record(actor, 'club.updated', 'Club', clubId, { fields: Object.keys(input) });
}

export const payeeSchema = z
  .object({ upiId, upiName: text(100), acceptsCash: z.boolean() })
  .refine((value) => value.upiId || value.acceptsCash, 'Add a UPI ID, or accept cash, so families can pay.');

export async function updatePayee(
  actor: Actor,
  clubId: string,
  input: z.infer<typeof payeeSchema>,
): Promise<void> {
  assertClubOwner(actor, clubId);
  await prisma.club.update({ where: { id: clubId }, data: input });
  await record(actor, 'club.updated', 'Club', clubId, { fields: ['payment details'] });
}

export async function updateConfig(
  actor: Actor,
  clubId: string,
  patch: ClubConfigPatch,
  context?: AuditContext,
) {
  assertClubOwner(actor, clubId);
  const next = await prisma.$transaction(async (tx) => {
    // Two screens saved at once must not undo each other.
    await tx.$queryRaw`SELECT "id" FROM "clubs" WHERE "id" = ${clubId} FOR UPDATE`;
    const { config } = await tx.club.findUniqueOrThrow({
      where: { id: clubId },
      select: { config: true },
    });
    const changed = applyConfigPatch(parseClubConfig(config), patch);
    assertBuildSupported(changed);
    await tx.club.update({
      where: { id: clubId },
      data: { config: serialiseClubConfig(changed) as Prisma.InputJsonObject },
    });
    return changed;
  });
  await record(actor, 'club.config_updated', 'Club', clubId, { changed: patch }, context);
  return next;
}

/** What is still missing before families can find and join the club. */
export async function setupProgress(clubId: string) {
  const club = await prisma.club.findUniqueOrThrow({
    where: { id: clubId },
    include: {
      centres: { where: { isActive: true }, select: { id: true } },
      coaches: { where: { isActive: true }, select: { id: true } },
      batches: {
        where: { isActive: true },
        select: { id: true, name: true, mode: true, coachId: true, schedule: { select: { id: true } } },
      },
      packages: { where: { isActive: true }, select: { batchId: true, mode: true } },
    },
  });
  const priced = (batch: (typeof club.batches)[number]) =>
    club.packages.some((pkg) => pkg.batchId === batch.id || (!pkg.batchId && pkg.mode === batch.mode));
  const name = (list: typeof club.batches) => list.map((batch) => batch.name).join(', ');
  const noCoach = club.batches.filter((batch) => !batch.coachId);
  const noTimes = club.batches.filter((batch) => batch.schedule.length === 0);
  const noPrice = club.batches.filter((batch) => !priced(batch));

  const steps = [
    { key: 'club', label: 'Club details', done: Boolean(club.description && club.contactPhone), need: 'Add a description and a contact number.' },
    { key: 'centres', label: 'Centres', done: club.centres.length > 0, need: 'Add the ground where you train.' },
    { key: 'coaches', label: 'Coaches', done: club.coaches.length > 0, need: 'Add at least one coach.' },
    {
      key: 'batches',
      label: 'Batches and times',
      done: club.batches.length > 0 && noCoach.length + noTimes.length === 0,
      need:
        club.batches.length === 0
          ? 'Create your first batch.'
          : noCoach.length > 0
            ? `Choose a coach for ${name(noCoach)}.`
            : `Add training times for ${name(noTimes)}.`,
    },
    {
      key: 'packages',
      label: 'Fees',
      done: club.packages.length > 0 && noPrice.length === 0,
      need: club.packages.length === 0 ? 'Create a package with its fee.' : `Add a package for ${name(noPrice)}.`,
    },
    { key: 'payments', label: 'Getting paid', done: Boolean(club.upiId) || club.acceptsCash, need: 'Add a UPI ID or accept cash.' },
  ];
  return { status: club.status, steps, ready: steps.every((step) => step.done) };
}

export async function publishClub(actor: Actor, clubId: string, context?: AuditContext) {
  assertClubOwner(actor, clubId);
  const { status, steps, ready } = await setupProgress(clubId);
  if (status === 'SUSPENDED') {
    throw ApiError.forbidden('Kyros has taken this club off the listing. Contact support.');
  }
  if (!ready) {
    throw ApiError.policyViolation('The club is not ready to go live yet.', {
      problems: steps.filter((step) => !step.done).map((step) => step.need),
    });
  }
  const club = await prisma.club.update({
    where: { id: clubId },
    data: { status: 'PUBLISHED', publishedAt: new Date(), setupStep: 10 },
  });
  await record(actor, 'club.published', 'Club', clubId, undefined, context);
  return club;
}

/** Hides the club from new families. Members carry on as before. */
export async function unpublishClub(actor: Actor, clubId: string): Promise<void> {
  assertClubOwner(actor, clubId);
  await prisma.club.updateMany({
    where: { id: clubId, status: 'PUBLISHED' },
    data: { status: 'DRAFT' },
  });
  await record(actor, 'club.updated', 'Club', clubId, { listed: false });
}

// ---------------------------------------------------------------------------
// Centres
// ---------------------------------------------------------------------------

export const centreSchema = z
  .object({
    name: z.string().trim().min(2, 'Give the centre a name.').max(120),
    address: z.string().trim().min(5, 'Enter the full address.').max(300),
    city: z.string().trim().min(2, 'Enter the city.').max(80),
    state: text(80),
    pincode: text(10),
    latitude: z.coerce.number().min(-90).max(90),
    longitude: z.coerce.number().min(-180).max(180),
    geofenceRadiusM: z.coerce.number().int().min(50).max(2000),
    amenities: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
    /** The owner's own turf on Kyros that is this same ground. */
    venueId: text(60),
  })
  .refine(({ latitude, longitude }) => latitude !== 0 || longitude !== 0, {
    message: 'Set the place on the map.',
    path: ['latitude'],
  });

export async function saveCentre(
  actor: Actor,
  clubId: string,
  centreId: string | null,
  input: z.infer<typeof centreSchema>,
): Promise<string> {
  assertClubOwner(actor, clubId);
  // Linking blocks the turf's calendar, so it takes owning both.
  if (input.venueId && !actor.isPlatformAdmin && !actor.venueIds.includes(input.venueId)) {
    const linked = centreId
      ? await prisma.centre.count({ where: { id: centreId, clubId, venueId: input.venueId } })
      : 0;
    if (linked === 0) throw ApiError.forbidden('You can only link a turf that you own.');
  }
  if (centreId) await mustBeOurs('centre', centreId, clubId);
  const centre = centreId
    ? await prisma.centre.update({ where: { id: centreId }, data: input })
    : await prisma.centre.create({ data: { ...input, clubId } });
  await record(actor, 'centre.saved', 'Centre', centre.id);
  return centre.id;
}

export async function archiveCentre(actor: Actor, clubId: string, centreId: string): Promise<void> {
  assertClubOwner(actor, clubId);
  await mustBeOurs('centre', centreId, clubId);
  const batches = await prisma.batch.count({ where: { centreId, isActive: true } });
  if (batches > 0) throw ApiError.conflict('Move or close the batches at this centre first.');
  await prisma.centre.update({ where: { id: centreId }, data: { isActive: false, venueId: null } });
  await record(actor, 'centre.saved', 'Centre', centreId, { closed: true });
}

async function mustBeOurs(
  kind: 'centre' | 'coach' | 'batch' | 'package',
  id: string,
  clubId: string,
): Promise<void> {
  const where = { id, clubId };
  const count =
    kind === 'centre'
      ? await prisma.centre.count({ where })
      : kind === 'coach'
        ? await prisma.coach.count({ where })
        : kind === 'batch'
          ? await prisma.batch.count({ where })
          : await prisma.package.count({ where });
  if (count === 0) throw ApiError.notFound(kind[0]!.toUpperCase() + kind.slice(1));
}

// ---------------------------------------------------------------------------
// Coaches
// ---------------------------------------------------------------------------

export const weeklySlot = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6),
    startMinute: z.number().int().min(0).max(1439),
    endMinute: z.number().int().min(1).max(1440),
  })
  .refine((slot) => slot.endMinute > slot.startMinute, 'The end must be after the start.');

export const coachSchema = z.object({
  name: z.string().trim().min(2, 'Enter the coach’s name.').max(100),
  phone: text(20),
  email: text(200),
  qualification: text(200),
  bio: text(1000),
  centreIds: z.array(z.string()).default([]),
  availability: z.array(weeklySlot).max(30).default([]),
});

export async function saveCoach(
  actor: Actor,
  clubId: string,
  coachId: string | null,
  { centreIds, availability, ...input }: z.infer<typeof coachSchema> & { photoUrl?: string },
): Promise<string> {
  assertClubOwner(actor, clubId);
  if (coachId) await mustBeOurs('coach', coachId, clubId);
  const ours = await prisma.centre.count({ where: { id: { in: centreIds }, clubId } });
  if (ours !== new Set(centreIds).size) throw ApiError.badRequest('Choose from this club’s centres.');

  const before = coachId ? await prisma.coach.findUniqueOrThrow({ where: { id: coachId } }) : null;
  const coach = await prisma.$transaction(async (tx) => {
    const saved = coachId
      ? await tx.coach.update({ where: { id: coachId }, data: input })
      : await tx.coach.create({ data: { ...input, clubId } });
    await tx.coachCentre.deleteMany({ where: { coachId: saved.id } });
    await tx.coachCentre.createMany({
      data: centreIds.map((centreId) => ({ centreId, coachId: saved.id })),
    });
    await tx.coachAvailability.deleteMany({ where: { coachId: saved.id } });
    await tx.coachAvailability.createMany({
      data: availability.map((slot) => ({ ...slot, coachId: saved.id })),
    });
    return saved;
  });
  if (input.photoUrl && before?.photoUrl !== input.photoUrl) await deleteStored(before?.photoUrl ?? null);
  await record(actor, 'coach.saved', 'Coach', coach.id);
  return coach.id;
}

/** The owner coaches too: their own login takes attendance. */
export async function coachMyself(actor: Actor, clubId: string): Promise<void> {
  assertClubOwner(actor, clubId);
  const existing = await prisma.coach.findFirst({ where: { clubId, accountId: actor.accountId } });
  const coach = existing
    ? await prisma.coach.update({ where: { id: existing.id }, data: { isActive: true } })
    : await prisma.coach.create({
        data: { clubId, accountId: actor.accountId, name: actor.name, phone: actor.phone },
      });
  await record(actor, 'coach.saved', 'Coach', coach.id, { owner: true });
}

/** Takes away a coach's access to the club at once. Their records stay. */
export async function removeCoach(actor: Actor, clubId: string, coachId: string): Promise<void> {
  assertClubOwner(actor, clubId);
  await mustBeOurs('coach', coachId, clubId);
  const batches = await prisma.batch.findMany({ where: { coachId }, select: { id: true } });
  await prisma.$transaction([
    prisma.coach.update({ where: { id: coachId }, data: { isActive: false } }),
    prisma.batch.updateMany({ where: { coachId }, data: { coachId: null } }),
    prisma.session.updateMany({
      where: { coachId, startsAt: { gt: new Date() } },
      data: { coachId: null },
    }),
    prisma.invite.deleteMany({ where: { coachId, acceptedAt: null } }),
  ]);
  for (const { id } of batches) await syncBatchThread(id);
  await record(actor, 'coach.saved', 'Coach', coachId, { removed: true });
}

// ---------------------------------------------------------------------------
// Batches
// ---------------------------------------------------------------------------

export const batchSchema = z
  .object({
    name: z.string().trim().min(2, 'Give the batch a name.').max(80),
    centreId: z.string().min(1, 'Choose a centre.'),
    coachId: text(60),
    mode: z.enum(['ACADEMY', 'CREDITS']),
    type: z.enum(['GENERAL', 'SQUAD', 'ELITE']),
    skillLevel: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ELITE']),
    minAge: z.coerce.number().int().min(3).max(80),
    maxAge: z.coerce.number().int().min(3).max(99),
    capacity: z.coerce.number().int().min(1, 'Enter how many players fit.').max(500),
    entryRules: text(1000),
    schedule: z.array(weeklySlot).max(21),
  })
  .refine(({ minAge, maxAge }) => minAge <= maxAge, {
    message: 'The youngest age must not be above the oldest.',
    path: ['minAge'],
  });

export async function saveBatch(
  actor: Actor,
  clubId: string,
  batchId: string | null,
  { schedule, ...input }: z.infer<typeof batchSchema>,
): Promise<{ batchId: string; clashes: Date[] }> {
  assertClubOwner(actor, clubId);
  await mustBeOurs('centre', input.centreId, clubId);
  if (input.coachId) await mustBeOurs('coach', input.coachId, clubId);
  if (batchId) {
    await mustBeOurs('batch', batchId, clubId);
    const before = await prisma.batch.findUniqueOrThrow({ where: { id: batchId } });
    if (before.mode !== input.mode && before.activeCount > 0) {
      throw ApiError.conflict('Members have already paid for this batch, so how it is paid for cannot change.');
    }
  }
  const batch = await prisma.$transaction(async (tx) => {
    const saved = batchId
      ? await tx.batch.update({ where: { id: batchId }, data: input })
      : await tx.batch.create({ data: { ...input, clubId } });
    await tx.batchSchedule.deleteMany({ where: { batchId: saved.id } });
    await tx.batchSchedule.createMany({
      data: schedule.map((slot) => ({ ...slot, batchId: saved.id })),
    });
    return saved;
  });
  const { clashes } = await planSessions(batch.id);
  await syncBatchThread(batch.id);
  await syncTrainingMode(clubId);
  await record(actor, 'batch.saved', 'Batch', batch.id);
  return { batchId: batch.id, clashes };
}

/** The club's own label follows from its batches. */
async function syncTrainingMode(clubId: string): Promise<void> {
  const modes = await prisma.batch.findMany({
    where: { clubId, isActive: true },
    distinct: ['mode'],
    select: { mode: true },
  });
  const [only] = modes;
  if (only) {
    await prisma.club.update({
      where: { id: clubId },
      data: { trainingMode: modes.length > 1 ? 'BOTH' : only.mode },
    });
  }
}

export const syllabusSchema = z
  .array(z.object({ title: z.string().trim().min(1).max(120), detail: z.string().trim().max(500).default('') }))
  .max(60);

/** Coaches of the batch may write its syllabus too; the caller checks that. */
export async function saveSyllabus(
  actor: Actor,
  batchId: string,
  modules: z.infer<typeof syllabusSchema>,
): Promise<void> {
  const titles = new Set(modules.map(({ title }) => title));
  if (titles.size !== modules.length) throw ApiError.badRequest('Two topics have the same name.');
  await prisma.batch.update({ where: { id: batchId }, data: { syllabus: modules } });
  await record(actor, 'batch.saved', 'Batch', batchId, { syllabus: modules.length });
}

export async function closeBatch(actor: Actor, clubId: string, batchId: string): Promise<void> {
  assertClubOwner(actor, clubId);
  await mustBeOurs('batch', batchId, clubId);
  const members = await prisma.membership.count({
    where: { batchId, status: { in: ['ACTIVE', 'PAUSED', 'PENDING_PAYMENT', 'PENDING_APPROVAL'] } },
  });
  if (members > 0) {
    throw ApiError.conflict(`Move the ${members} ${members === 1 ? 'player' : 'players'} to another batch first.`);
  }
  await prisma.batch.update({ where: { id: batchId }, data: { isActive: false } });
  await planSessions(batchId);
  await syncBatchThread(batchId);
  await syncTrainingMode(clubId);
  await record(actor, 'batch.saved', 'Batch', batchId, { closed: true });
}

// ---------------------------------------------------------------------------
// Packages
// ---------------------------------------------------------------------------

export const packageSchema = z
  .object({
    tierName: z.string().trim().min(2, 'Give the package a name.').max(80),
    description: text(1000),
    batchId: text(60),
    billingType: z.enum(['MONTHLY', 'TERM', 'CREDIT_PACK', 'PER_SESSION']),
    pricePaise: z.number().int().min(0).max(100_000_000),
    registrationFeePaise: z.number().int().min(0).max(100_000_000),
    creditSessions: z.number().int().min(1).max(200).nullable(),
    termMonths: z.number().int().min(1).max(24).nullable(),
    inclusions: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
    partPaymentAllowed: z.boolean(),
    addOns: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(80),
          pricePaise: z.number().int().min(0).max(100_000_000),
          mandatory: z.boolean(),
          oneTime: z.boolean(),
        }),
      )
      .max(15)
      .default([]),
  })
  .refine((value) => value.billingType !== 'CREDIT_PACK' || value.creditSessions, {
    message: 'Say how many sessions the pack has.',
    path: ['creditSessions'],
  })
  .refine((value) => value.billingType !== 'TERM' || value.termMonths, {
    message: 'Say how many months the term has.',
    path: ['termMonths'],
  });

export async function savePackage(
  actor: Actor,
  clubId: string,
  packageId: string | null,
  { addOns, ...input }: z.infer<typeof packageSchema>,
): Promise<string> {
  assertClubOwner(actor, clubId);
  const mode: 'CREDITS' | 'ACADEMY' = ['CREDIT_PACK', 'PER_SESSION'].includes(input.billingType)
    ? 'CREDITS'
    : 'ACADEMY';
  if (input.batchId) {
    const batch = await prisma.batch.findFirst({ where: { id: input.batchId, clubId } });
    if (!batch) throw ApiError.badRequest('Choose one of this club’s batches.');
    if (batch.mode !== mode) {
      throw ApiError.badRequest(
        batch.mode === 'CREDITS'
          ? `${batch.name} is paid by the session. Choose a pack or a single session.`
          : `${batch.name} is paid by the month or term.`,
      );
    }
  }
  const data = {
    ...input,
    mode,
    creditSessions: mode === 'CREDITS' ? (input.creditSessions ?? 1) : null,
    termMonths: input.billingType === 'TERM' ? input.termMonths : null,
  };
  if (packageId) {
    await mustBeOurs('package', packageId, clubId);
    const before = await prisma.package.findUniqueOrThrow({
      where: { id: packageId },
      include: { _count: { select: { memberships: true } } },
    });
    if (before._count.memberships > 0 && before.billingType !== data.billingType) {
      throw ApiError.conflict('Members already have this package. Make a new one to charge in a different way.');
    }
  }
  const saved = await prisma.$transaction(async (tx) => {
    const pkg = packageId
      ? await tx.package.update({ where: { id: packageId }, data })
      : await tx.package.create({ data: { ...data, clubId } });
    await tx.packageAddOn.deleteMany({ where: { packageId: pkg.id } });
    await tx.packageAddOn.createMany({ data: addOns.map((addOn) => ({ ...addOn, packageId: pkg.id })) });
    return pkg;
  });
  await record(actor, 'package.saved', 'Package', saved.id, { pricePaise: saved.pricePaise });
  return saved.id;
}

/** Takes a package off sale. Members who have it keep it. */
export async function setPackageOnSale(
  actor: Actor,
  clubId: string,
  packageId: string,
  isActive: boolean,
): Promise<void> {
  assertClubOwner(actor, clubId);
  await mustBeOurs('package', packageId, clubId);
  await prisma.package.update({ where: { id: packageId }, data: { isActive } });
  await record(actor, 'package.saved', 'Package', packageId, { onSale: isActive });
}

// ---------------------------------------------------------------------------
// Demo slots
// ---------------------------------------------------------------------------

export async function addDemoSlots(
  actor: Actor,
  clubId: string,
  input: { centreId: string; startsAt: Date; endsAt: Date; capacity: number; weeks: number },
): Promise<number> {
  assertClubOwner(actor, clubId);
  await mustBeOurs('centre', input.centreId, clubId);
  if (input.startsAt <= new Date()) throw ApiError.badRequest('Choose a time in the future.');
  if (input.endsAt <= input.startsAt) throw ApiError.badRequest('The end must be after the start.');
  const { count } = await prisma.demoSlot.createMany({
    data: Array.from({ length: Math.min(26, Math.max(1, input.weeks)) }, (_, week) => ({
      clubId,
      centreId: input.centreId,
      capacity: input.capacity,
      startsAt: new Date(input.startsAt.getTime() + week * 7 * DAY_MS),
      endsAt: new Date(input.endsAt.getTime() + week * 7 * DAY_MS),
    })),
  });
  await record(actor, 'demo.slots_changed', 'Club', clubId, { added: count });
  return count;
}

export async function removeDemoSlot(actor: Actor, clubId: string, slotId: string): Promise<void> {
  assertClubOwner(actor, clubId);
  const { count } = await prisma.demoSlot.deleteMany({
    where: { id: slotId, clubId, demoBookings: { none: {} } },
  });
  if (count === 0) {
    const closed = await prisma.demoSlot.updateMany({
      where: { id: slotId, clubId },
      data: { isActive: false },
    });
    if (closed.count === 0) throw ApiError.notFound('Demo slot');
  }
  await record(actor, 'demo.slots_changed', 'Club', clubId, { removed: slotId });
}
