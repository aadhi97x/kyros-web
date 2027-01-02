/**
 * Sample data: two clubs and a turf with a few months of ordinary use behind
 * them, so every screen has something to show.
 *
 *   Bengaluru Strikers FC   demo first, the club picks the batch and approves,
 *                           instalments, pauses, waitlist
 *   Kochi Coastal Academy   families pick a batch, pay and start
 *
 * It deletes everything first, so never run it where real people are.
 */

import { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { prisma } from '../src/lib/db';
import { addDays, addMonths, DAY_MS, istDay, istTime, weekday } from '../src/lib/ist';
import { syncBatchThread } from '../src/domain/chat/service';
import { applyConfigPatch, defaultClubConfig, serialiseClubConfig } from '../src/domain/config/engine';
import { CONSENT_NOTICE_VERSION, renderNotice, type ConsentScope } from '../src/domain/consent/scopes';
import { deriveIsMinor } from '../src/domain/player/age';
import { planSessions } from '../src/domain/schedule/service';

const LOCAL_PASSWORD = 'kyros-dev-2026';
const PASSWORD = process.env.SEED_PASSWORD || LOCAL_PASSWORD;
const NOW = new Date();
const TODAY = istDay(NOW);
const MONTH = istTime(`${TODAY.slice(0, 7)}-01`);

/** The same sequence every time, so two runs give the same data. */
let state = 7;
const random = () => {
  state = (state * 48271) % 2147483647;
  return state / 2147483647;
};
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
const json = (config: Parameters<typeof serialiseClubConfig>[0]) =>
  serialiseClubConfig(config) as Prisma.InputJsonObject;
const weekly = (days: number[], startMinute: number, minutes = 90) =>
  days.map((dayOfWeek) => ({ dayOfWeek, startMinute, endMinute: startMinute + minutes }));

/** The local password is published in the README, so it never leaves this machine. */
function assertMaySeed() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed a production database.');
  const { hostname } = new URL(process.env.DATABASE_URL ?? '');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname) && PASSWORD === LOCAL_PASSWORD) {
    throw new Error('Set SEED_PASSWORD to a private value before seeding a hosted database.');
  }
}

const BOYS = ['Aditya', 'Rohan', 'Kabir', 'Vihaan', 'Ishaan', 'Nikhil', 'Farhan', 'Joel', 'Arnav', 'Dev', 'Karthik', 'Sameer', 'Yash', 'Neel', 'Rehan', 'Tarun'];
const GIRLS = ['Meera', 'Ananya', 'Zara', 'Riya', 'Tara', 'Sana', 'Kavya', 'Nila'];
const ADULTS = ['Manoj', 'Sneha', 'Rakesh', 'Divya', 'Imran', 'Lakshmi', 'George', 'Pooja', 'Vikram', 'Asha'];
const SURNAMES = ['Nair', 'Iyer', 'Rao', 'Khan', 'Fernandes', 'Reddy', 'Patil', 'Menon', 'Gowda', 'Shetty', 'Thomas', 'Joshi'];
const SCOPES: ConsentScope[] = ['ENROLLMENT_ADMIN', 'ATTENDANCE_RECORDS', 'COACH_ASSESSMENTS', 'MEDICAL_EMERGENCY', 'BATCH_CHAT'];

async function consent(playerProfileId: string, accountId: string) {
  await prisma.consentRecord.create({
    data: {
      playerProfileId,
      consentingAccountId: accountId,
      scopes: SCOPES,
      noticeVersion: CONSENT_NOTICE_VERSION,
      noticeText: renderNotice(SCOPES),
      verificationMethod: 'MOCK',
      verificationReference: 'sample_data',
      verifiedAt: NOW,
      state: 'ACTIVE',
    },
  });
  await prisma.account.update({ where: { id: accountId }, data: { hasConsentOnFile: true } });
}

const bornFor = (age: number) => new Date(addMonths(NOW, -12 * age).getTime() - (20 + Math.floor(random() * 300)) * DAY_MS);

async function main() {
  assertMaySeed();
  console.info('Emptying the database…');
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "accounts", "clubs", "venues", "audit_events", "notifications", "rate_limits" CASCADE',
  );

  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  let nextPhone = 9_810_000_100;
  const person = (name: string, role: 'MEMBER' | 'CLUB_OWNER' | 'COACH' | 'VENUE_OWNER' | 'PLATFORM_ADMIN', phone?: string, type: 'GUARDIAN' | 'ADULT_PLAYER' | 'UNSET' = 'UNSET') =>
    prisma.account.create({
      data: { name, role, type, phone: phone ?? `+91${nextPhone++}`, passwordHash, status: 'ACTIVE', phoneVerifiedAt: NOW },
    });

  console.info('People…');
  const ravi = await person('Ravi Menon', 'CLUB_OWNER', '+919800000001');
  const anjali = await person('Anjali Nair', 'CLUB_OWNER', '+919800000002');
  const suresh = await person('Suresh Kumar', 'COACH', '+919800000003');
  const leena = await person('Leena Mathew', 'COACH', '+919800000004');
  const priya = await person('Priya Sharma', 'MEMBER', '+919800000010', 'GUARDIAN');
  const arjun = await person('Arjun Das', 'MEMBER', '+919800000011', 'ADULT_PLAYER');
  const faizal = await person('Faizal Rahman', 'VENUE_OWNER', '+919800000020');
  await person('Kyros Support', 'PLATFORM_ADMIN', '+919800000099');

  const player = async (account: { id: string; name: string; phone: string }, fullName: string, age: number, more: Partial<Prisma.PlayerProfileUncheckedCreateInput> = {}) => {
    const dateOfBirth = bornFor(age);
    const isMinor = deriveIsMinor(dateOfBirth);
    const created = await prisma.playerProfile.create({
      data: {
        accountId: account.id,
        fullName,
        dateOfBirth,
        isMinor,
        positions: [pick(['Goalkeeper', 'Defender', 'Midfielder', 'Forward'])],
        preferredFoot: random() < 0.8 ? 'RIGHT' : 'LEFT',
        emergencyName: account.name,
        emergencyPhone: account.phone,
        ...more,
      },
    });
    return created;
  };

  console.info('Bengaluru Strikers FC…');
  const strikers = await prisma.club.create({
    data: {
      ownerAccountId: ravi.id,
      name: 'Bengaluru Strikers FC',
      slug: 'bengaluru-strikers-fc',
      description:
        'Football for ages 6 to 16 and adults in Koramangala, with licensed coaches and small groups. Come for a demo session first; the coach then suggests the right batch.',
      contactEmail: 'hello@strikers.test',
      contactPhone: ravi.phone,
      status: 'PUBLISHED',
      publishedAt: addMonths(NOW, -8),
      trainingMode: 'BOTH',
      setupStep: 10,
      upiId: 'strikers@okhdfcbank',
      upiName: 'Bengaluru Strikers FC',
      config: json(
        applyConfigPatch(defaultClubConfig(), {
          demo: { enabled: true, requiredBeforeEnrollment: true, feePaise: 20_000 },
          enrollment: { batchAssignment: 'COACH_ASSIGNED', approval: 'REQUIRED', waitlistMaxSize: 20 },
          payments: { partPaymentAllowed: true, partPaymentSplits: 3, partPaymentUpfrontBps: 4000 },
          pause: { minDays: 14, noticeDays: 5 },
          communication: { directChatEnabled: true },
        }),
      ),
    },
  });
  const koramangala = await prisma.centre.create({
    data: {
      clubId: strikers.id,
      name: 'Koramangala Ground',
      address: '80 Feet Road, Koramangala 4th Block',
      city: 'Bengaluru',
      state: 'Karnataka',
      pincode: '560034',
      latitude: 12.9345,
      longitude: 77.6266,
      amenities: ['Floodlights', 'Changing rooms', 'Parking', 'Drinking water'],
    },
  });
  const coachOf = (account: { id: string; name: string; phone: string }, clubId: string, centreId: string, qualification: string, bio: string) =>
    prisma.coach.create({
      data: {
        clubId,
        accountId: account.id,
        name: account.name,
        phone: account.phone,
        qualification,
        bio,
        centres: { create: { centreId } },
        availability: { create: weekly([1, 2, 3, 4, 5, 6], 16 * 60, 180) },
      },
    });
  const coachSuresh = await coachOf(suresh, strikers.id, koramangala.id, 'AFC B Licence', 'Fourteen years with youth teams across Karnataka.');
  const coachLeena = await coachOf(leena, strikers.id, koramangala.id, 'AIFF D Licence', 'Played for the state; works with the youngest groups.');

  const batch = (data: Omit<Prisma.BatchUncheckedCreateInput, 'clubId' | 'centreId'>, clubId = strikers.id, centreId = koramangala.id) =>
    prisma.batch.create({ data: { ...data, clubId, centreId } });
  const syllabus = ['First touch and turning', 'Passing under pressure', '1v1 defending', 'Finishing', 'Small-sided games'].map((title) => ({ title, detail: '' }));
  const u9 = await batch({ name: 'Under 9', mode: 'ACADEMY', minAge: 6, maxAge: 9, capacity: 16, coachId: coachLeena.id, syllabus, schedule: { create: weekly([2, 4], 16 * 60 + 30, 60) } });
  const u12 = await batch({ name: 'Under 12', mode: 'ACADEMY', minAge: 9, maxAge: 12, capacity: 20, coachId: coachSuresh.id, syllabus, schedule: { create: weekly([1, 3, 5], 16 * 60 + 30) } });
  const u16 = await batch({ name: 'Under 16 squad', mode: 'ACADEMY', type: 'SQUAD', skillLevel: 'ADVANCED', minAge: 13, maxAge: 16, capacity: 14, coachId: coachSuresh.id, entryRules: 'By selection. Players come to at least four of every five sessions.', syllabus, schedule: { create: weekly([1, 3, 5], 18 * 60 + 15) } });
  const weekend = await batch({ name: 'Adults, weekend mornings', mode: 'CREDITS', skillLevel: 'INTERMEDIATE', minAge: 17, maxAge: 50, capacity: 22, coachId: coachLeena.id, schedule: { create: weekly([0, 6], 7 * 60) } });

  const sold = (data: Omit<Prisma.PackageUncheckedCreateInput, 'clubId'>, clubId = strikers.id) => prisma.package.create({ data: { ...data, clubId } });
  const kit = { create: [{ name: 'Jersey and shorts', pricePaise: 120_000, mandatory: true, oneTime: true }, { name: 'Training bag', pricePaise: 90_000, mandatory: false, oneTime: true }] };
  const u9Monthly = await sold({ batchId: u9.id, tierName: 'Monthly, 2 days a week', mode: 'ACADEMY', billingType: 'MONTHLY', pricePaise: 220_000, registrationFeePaise: 100_000, inclusions: ['Monthly report'], addOns: kit });
  const u12Monthly = await sold({ batchId: u12.id, tierName: 'Monthly, 3 days a week', mode: 'ACADEMY', billingType: 'MONTHLY', pricePaise: 280_000, registrationFeePaise: 150_000, partPaymentAllowed: true, inclusions: ['Monthly report', 'Match days'], addOns: kit });
  await sold({ batchId: u12.id, tierName: 'Term of 3 months', mode: 'ACADEMY', billingType: 'TERM', termMonths: 3, pricePaise: 780_000, registrationFeePaise: 150_000, partPaymentAllowed: true, inclusions: ['Monthly report', 'Match days'], addOns: kit });
  const u16Monthly = await sold({ batchId: u16.id, tierName: 'Squad, monthly', mode: 'ACADEMY', billingType: 'MONTHLY', pricePaise: 350_000, registrationFeePaise: 150_000, inclusions: ['Strength and conditioning', 'Tournaments'] });
  const tenPack = await sold({ batchId: weekend.id, tierName: '10 sessions', mode: 'CREDITS', billingType: 'CREDIT_PACK', creditSessions: 10, pricePaise: 400_000 });
  await sold({ batchId: weekend.id, tierName: 'One session', mode: 'CREDITS', billingType: 'PER_SESSION', creditSessions: 1, pricePaise: 50_000 });

  /** A member who joined some months ago and has paid since, perhaps not this month. */
  const enroll = async (
    who: { id: string; accountId: string },
    pkg: { id: string; batchId: string | null; pricePaise: number; creditSessions: number | null },
    clubId: string,
    { months, owes = false, status = 'ACTIVE' as const }: { months: number; owes?: boolean; status?: 'ACTIVE' | 'PAUSED' },
  ) => {
    const batchId = pkg.batchId!;
    const startDate = addMonths(MONTH, -months);
    const credits = pkg.creditSessions;
    const periods = credits ? 1 : months + 1;
    const membership = await prisma.membership.create({
      data: {
        playerProfileId: who.id,
        packageId: pkg.id,
        batchId,
        status,
        startDate,
        totalPaise: pkg.pricePaise * periods,
        paidPaise: pkg.pricePaise * (periods - (owes ? 1 : 0)),
        creditsTotal: credits,
        creditsRemaining: credits && 2 + Math.floor(random() * 7),
        currentPeriodStart: credits ? null : MONTH,
        currentPeriodEnd: credits ? null : addMonths(MONTH, 1),
      },
    });
    for (let index = 0; index < periods; index += 1) {
      const dueDate = addMonths(startDate, index);
      const unpaid = owes && index === periods - 1;
      const paidAt = new Date(Math.min(NOW.getTime() - 3_600_000, dueDate.getTime() + Math.floor(random() * 4 + 0.4) * DAY_MS));
      const fee = await prisma.instalment.create({
        data: {
          membershipId: membership.id,
          sequence: index + 1,
          amountPaise: pkg.pricePaise,
          dueDate,
          paidAt: unpaid ? null : paidAt,
          kind: index === 0 ? 'INSTALMENT' : 'RENEWAL',
          label: index === 0 ? 'First fee' : 'Monthly fee',
          periodStart: credits ? null : dueDate,
          periodEnd: credits ? null : addMonths(dueDate, 1),
        },
      });
      if (unpaid) continue;
      const cash = random() < 0.25;
      const payment = await prisma.payment.create({
        data: {
          accountId: who.accountId,
          clubId,
          membershipId: membership.id,
          instalmentId: fee.id,
          type: index === 0 ? 'MEMBERSHIP_FEE' : 'RENEWAL',
          status: 'SUCCEEDED',
          method: cash ? 'CASH' : 'UPI',
          reference: cash ? null : String(Math.floor(random() * 9e11 + 1e11)),
          amountPaise: pkg.pricePaise,
          idempotencyKey: `sample:${fee.id}`,
          paidAt,
          createdAt: paidAt,
        },
      });
      await prisma.instalment.update({ where: { id: fee.id }, data: { paymentId: payment.id } });
    }
    await prisma.batch.update({ where: { id: batchId }, data: { activeCount: { increment: 1 } } });
    return membership;
  };

  const family = async (age: number) => {
    const surname = pick(SURNAMES);
    const parent = await person(`${pick(ADULTS)} ${surname}`, 'MEMBER', undefined, 'GUARDIAN');
    const girl = random() < 0.35;
    const child = await player(parent, `${pick(girl ? GIRLS : BOYS)} ${surname}`, age, {
      gender: girl ? 'FEMALE' : 'MALE',
      medicalNotes: random() < 0.12 ? 'Asthma, carries an inhaler' : null,
    });
    await consent(child.id, parent.id);
    return child;
  };

  const aarav = await player(priya, 'Aarav Sharma', 11, { gender: 'MALE', positions: ['Midfielder'], emergencyRelation: 'Mother' });
  await consent(aarav.id, priya.id);
  await player(priya, 'Diya Sharma', 8, { gender: 'FEMALE', positions: ['Forward'], emergencyRelation: 'Mother' });
  await enroll(aarav, u12Monthly, strikers.id, { months: 4 });

  const fill = async (count: number, ages: number[], pkg: Parameters<typeof enroll>[1], clubId: string) => {
    for (let index = 0; index < count; index += 1) {
      await enroll(await family(pick(ages)), pkg, clubId, { months: Math.floor(random() * 6), owes: random() < 0.14 });
    }
  };
  await fill(11, [7, 8], u9Monthly, strikers.id);
  await fill(15, [10, 11], u12Monthly, strikers.id);
  await fill(14, [14, 15], u16Monthly, strikers.id);
  const arjunPlayer = await player(arjun, 'Arjun Das', 26, { gender: 'MALE', positions: ['Defender'] });
  await enroll(arjunPlayer, tenPack, strikers.id, { months: 1 });
  for (let index = 0; index < 9; index += 1) {
    const account = await person(`${pick(ADULTS)} ${pick(SURNAMES)}`, 'MEMBER', undefined, 'ADULT_PLAYER');
    await enroll(await player(account, account.name, 20 + Math.floor(random() * 15)), tenPack, strikers.id, { months: Math.floor(random() * 4) });
  }

  // Waiting for the club: two approvals, one batch request, two on the waitlist.
  for (let index = 0; index < 2; index += 1) {
    const child = await family(11);
    await prisma.membership.create({
      data: { playerProfileId: child.id, packageId: u12Monthly.id, batchId: u12.id, status: 'PENDING_APPROVAL', totalPaise: 550_000 },
    });
  }
  await prisma.placementRequest.create({
    data: { clubId: strikers.id, playerProfileId: (await family(8)).id, note: 'Played for a year at school.' },
  });
  for (let position = 1; position <= 2; position += 1) {
    await prisma.waitlistEntry.create({
      data: { batchId: u16.id, packageId: u16Monthly.id, playerProfileId: (await family(14)).id, position },
    });
  }

  // Demo sessions: a few booked, and one that still needs the coach's words.
  for (let week = 0; week < 4; week += 1) {
    const day = addDays(TODAY, 2 + week * 7);
    const slot = await prisma.demoSlot.create({
      data: { clubId: strikers.id, centreId: koramangala.id, startsAt: istTime(day, 17 * 60), endsAt: istTime(day, 18 * 60), capacity: 6 },
    });
    for (let index = 0; week === 0 && index < 2; index += 1) {
      const child = await family(pick([7, 10, 11]));
      await prisma.demoBooking.create({
        data: { clubId: strikers.id, playerProfileId: child.id, accountId: child.accountId, demoSlotId: slot.id, scheduledAt: slot.startsAt, status: 'CONFIRMED', feePaise: 20_000 },
      });
      await prisma.demoSlot.update({ where: { id: slot.id }, data: { bookedCount: { increment: 1 } } });
    }
  }
  const tried = await family(10);
  await prisma.demoBooking.create({
    data: { clubId: strikers.id, playerProfileId: tried.id, accountId: tried.accountId, scheduledAt: istTime(addDays(TODAY, -1), 17 * 60), status: 'CONFIRMED', feePaise: 20_000 },
  });

  console.info('Kochi Coastal Academy…');
  const coastal = await prisma.club.create({
    data: {
      ownerAccountId: anjali.id,
      name: 'Kochi Coastal Academy',
      slug: 'kochi-coastal-academy',
      description: 'Weekday evening football by the water for ages 7 to 14. Two free classes before you decide.',
      contactEmail: 'hello@coastal.test',
      contactPhone: anjali.phone,
      status: 'PUBLISHED',
      publishedAt: addMonths(NOW, -5),
      setupStep: 10,
      upiId: 'coastal@oksbi',
      config: json(
        applyConfigPatch(defaultClubConfig(), {
          enrollment: { waitlistEnabled: false, trialClassEnabled: true, trialClassCount: 2 },
          pause: { allowed: false },
          refunds: { carryover: 'NEITHER', refundIfNeverAttended: false, cancellationNoticeDays: 7 },
        }),
      ),
    },
  });
  const marine = await prisma.centre.create({
    data: { clubId: coastal.id, name: 'Marine Drive Turf', address: 'Marine Drive, Ernakulam', city: 'Kochi', state: 'Kerala', pincode: '682031', latitude: 9.9816, longitude: 76.2772, amenities: ['Floodlights', 'Drinking water'] },
  });
  const coachAnjali = await coachOf(anjali, coastal.id, marine.id, 'AIFF D Licence', 'Founder and head coach.');
  const juniors = await batch({ name: 'Juniors', mode: 'ACADEMY', minAge: 7, maxAge: 10, capacity: 18, coachId: coachAnjali.id, syllabus, schedule: { create: weekly([2, 4], 16 * 60 + 30) } }, coastal.id, marine.id);
  const teens = await batch({ name: 'Teens', mode: 'ACADEMY', minAge: 11, maxAge: 14, capacity: 18, coachId: coachAnjali.id, syllabus, schedule: { create: weekly([1, 3, 5], 17 * 60) } }, coastal.id, marine.id);
  const juniorsMonthly = await sold({ batchId: juniors.id, tierName: 'Juniors, monthly', mode: 'ACADEMY', billingType: 'MONTHLY', pricePaise: 180_000, registrationFeePaise: 50_000 }, coastal.id);
  const teensMonthly = await sold({ batchId: teens.id, tierName: 'Teens, monthly', mode: 'ACADEMY', billingType: 'MONTHLY', pricePaise: 210_000, registrationFeePaise: 50_000 }, coastal.id);
  await fill(9, [8, 9], juniorsMonthly, coastal.id);
  await fill(12, [12, 13], teensMonthly, coastal.id);

  console.info('Training, attendance, reports and messages…');
  const absentOften = new Set<string>();
  for (const { id: batchId } of [u9, u12, u16, weekend, juniors, teens]) {
    const { schedule, memberships, coachId, centreId } = await prisma.batch.findUniqueOrThrow({
      where: { id: batchId },
      include: { schedule: true, memberships: { where: { status: 'ACTIVE' } } },
    });
    if (memberships[2]) absentOften.add(memberships[2].playerProfileId);
    for (let back = 90; back >= 1; back -= 1) {
      const day = addDays(TODAY, -back);
      const slot = schedule.find((row) => row.dayOfWeek === weekday(day));
      if (!slot) continue;
      const startsAt = istTime(day, slot.startMinute);
      const session = await prisma.session.create({
        data: { batchId, centreId, startsAt, endsAt: istTime(day, slot.endMinute), slotStart: startsAt, status: 'COMPLETED', syllabusModule: pick(syllabus).title },
      });
      await prisma.attendance.createMany({
        data: memberships
          .filter((row) => row.startDate! <= startsAt)
          .map((row) => {
            const chance = absentOften.has(row.playerProfileId) && back < 25 ? 0.1 : 0.87;
            const roll = random();
            return {
              sessionId: session.id,
              playerProfileId: row.playerProfileId,
              status: roll < chance - 0.05 ? ('PRESENT' as const) : roll < chance ? ('LATE' as const) : ('ABSENT' as const),
              markedByCoachId: coachId,
              markedAt: session.endsAt,
            };
          }),
      });
      if (coachId) {
        const minutesLate = random() < 0.15 ? 5 + Math.floor(random() * 15) : 0;
        await prisma.coachCheckIn.create({
          data: { coachId, sessionId: session.id, checkedInAt: new Date(startsAt.getTime() + (minutesLate - 5) * 60_000), latitude: 12.9345, longitude: 77.6266, distanceFromCentreM: 20, withinGeofence: true, minutesLate },
        });
      }
    }
    await planSessions(batchId);
    await syncBatchThread(batchId);
  }

  await prisma.assessment.create({
    data: {
      playerProfileId: aarav.id,
      coachId: coachSuresh.id,
      period: 'MONTHLY',
      skillRatings: { Dribbling: 4, Passing: 3, Shooting: 3, 'First touch': 4, Defending: 2, Attitude: 5 },
      notes: 'Aarav has grown into the midfield role. His passing range is improving, and he can be braver when he defends.',
      publishedAt: new Date(NOW.getTime() - 6 * DAY_MS),
      createdAt: new Date(NOW.getTime() - 6 * DAY_MS),
    },
  });
  const thread = await prisma.chatThread.findUniqueOrThrow({ where: { batchId: u12.id } });
  await prisma.chatMessage.createMany({
    data: [
      { threadId: thread.id, senderAccountId: suresh.id, body: 'Please send a full water bottle on Monday. We will use the far pitch.', createdAt: new Date(NOW.getTime() - 5 * 3_600_000) },
      { threadId: thread.id, senderAccountId: priya.id, body: 'Noted, thank you coach.', createdAt: new Date(NOW.getTime() - 4 * 3_600_000) },
    ],
  });

  console.info('Greenfield Turf Arena…');
  const greenfield = await prisma.venue.create({
    data: {
      ownerAccountId: faizal.id,
      name: 'Greenfield Turf Arena',
      description: 'Floodlit 5-a-side pitch with parking and showers. The gate is next to the petrol pump.',
      address: 'Sector 2, HSR Layout',
      city: 'Bengaluru',
      state: 'Karnataka',
      pincode: '560102',
      latitude: 12.9121,
      longitude: 77.6446,
      sizeLabel: '5-a-side',
      amenities: ['Floodlights', 'Parking', 'Showers'],
      hourlyRatePaise: 150_000,
      status: 'PUBLISHED',
      upiId: 'greenfield@okaxis',
      availability: { create: weekly([0, 1, 2, 3, 4, 5, 6], 6 * 60, 17 * 60) },
    },
  });
  for (let offset = -20; offset <= 6; offset += 1) {
    for (const hour of [18, 20, 21]) {
      if (random() < 0.45) continue;
      const startsAt = istTime(addDays(TODAY, offset), hour * 60);
      const past = startsAt < NOW;
      const booking = await prisma.booking.create({
        data: {
          venueId: greenfield.id,
          bookedByAccountId: random() < 0.3 ? arjun.id : faizal.id,
          customerName: `${pick(ADULTS)} ${pick(SURNAMES)}`,
          customerPhone: `+91${nextPhone++}`,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3_600_000),
          status: past ? 'COMPLETED' : 'CONFIRMED',
          confirmedAt: new Date(startsAt.getTime() - 2 * DAY_MS),
          amountPaise: 150_000,
          payoutPaise: 150_000,
        },
      });
      if (!past) continue;
      await prisma.payment.create({
        data: { accountId: booking.bookedByAccountId, venueId: greenfield.id, bookingId: booking.id, type: 'TURF_BOOKING', status: 'SUCCEEDED', method: pick(['UPI', 'CASH'] as const), amountPaise: 150_000, idempotencyKey: `sample:${booking.id}`, paidAt: startsAt, createdAt: startsAt },
      });
    }
  }

  // What families thought, and the average the listing shows.
  const clubReview = (clubId: string, accountId: string, rating: number, comment: string) =>
    prisma.review.create({ data: { clubId, accountId, rating, comment } });
  await clubReview(strikers.id, priya.id, 5, 'Patient coaches, and we always know when training changes.');
  await clubReview(strikers.id, arjun.id, 4, 'Good level at the weekend sessions.');
  await prisma.club.update({ where: { id: strikers.id }, data: { ratingAverage: 4.5, ratingCount: 2 } });
  await prisma.review.create({ data: { venueId: greenfield.id, accountId: arjun.id, rating: 4, comment: 'Lights are good, parking fills up by seven.' } });
  await prisma.venue.update({ where: { id: greenfield.id }, data: { ratingAverage: 4, ratingCount: 1 } });

  console.info(`
Done. Every account uses ${process.env.SEED_PASSWORD ? 'the SEED_PASSWORD you set' : `the password ${PASSWORD}`}.

  Owner of Bengaluru Strikers FC   +919800000001
  Owner of Kochi Coastal Academy   +919800000002
  Coaches                          +919800000003, +919800000004
  Parent with two children         +919800000010
  Adult player                     +919800000011
  Turf owner                       +919800000020
  Kyros support                    +919800000099
`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
