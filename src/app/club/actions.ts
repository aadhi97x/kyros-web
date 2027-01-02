'use server';

/** Everything the club's pages can do. The services decide who may. */

import { act, list, number, on, paise, picture, rows, text, type FormResult } from '@/lib/web-action';
import { ApiError } from '@/lib/api/errors';
import { istTime, showDateTime, clockToMinute } from '@/lib/ist';
import { storeImage } from '@/lib/files';
import { assertCanManageBatch, assertCanManageSession, assertClubOwner } from '@/lib/auth/rbac';
import { prisma } from '@/lib/db';
import { plural } from '@/lib/words';
import type { Actor } from '@/lib/auth/session';
import * as manage from '@/domain/club/manage';
import { familyInviteSchema, inviteCoach, inviteFamilies, removeInvite } from '@/domain/club/invites';
import { answerApplication, placePlayer, promoteFromWaitlist, removeFromWaitlist } from '@/domain/enrollment/service';
import { confirmCheckSchema, confirmIdCheck, lookUpCheck } from '@/domain/consent/in-person';
import { demoFeedbackSchema, recordDemoFeedback } from '@/domain/demo/service';
import { addSession, cancelSession, updateSession } from '@/domain/schedule/service';
import { syncAttendance, type AttendanceMark } from '@/domain/attendance/service';
import { cancelMembership, moveToBatch, pauseMembership, resumeMembership } from '@/domain/membership/service';
import { confirmPayment, recordPayment, recordPaymentSchema, rejectPayment } from '@/domain/money/payments';
import { openDirectThread, postMessage, removeMessage } from '@/domain/chat/service';
import { assessmentSchema, publishAssessment, writeAssessment } from '@/domain/player/reports';

type Result = Promise<FormResult>;

/** A day and a clock time as typed, in Indian time. */
function moment(form: FormData, day: string, time: string): Date {
  const [d, t] = [text(form, day), text(form, time)];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}/.test(t)) throw ApiError.badRequest('Choose the day and the time.');
  return istTime(d, clockToMinute(t));
}

function dayOf(form: FormData, key: string): Date {
  const typed = text(form, key);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(typed)) throw ApiError.badRequest('Choose the days.');
  return istTime(typed);
}

// --- The club ---------------------------------------------------------------

const clubFields = (form: FormData) =>
  manage.clubSchema.parse({
    name: text(form, 'name'),
    description: text(form, 'description'),
    contactEmail: text(form, 'contactEmail'),
    contactPhone: text(form, 'contactPhone'),
    registrationNumber: text(form, 'registrationNumber'),
    gstin: text(form, 'gstin'),
  });

export async function createClub(form: FormData): Result {
  return act(async (actor, context) => {
    const club = await manage.createClub(actor, clubFields(form), context);
    return { go: `/club/${club.id}` };
  });
}

export async function saveClub(clubId: string, form: FormData): Result {
  return act(async (actor) => {
    assertClubOwner(actor, clubId);
    const logo = await picture(form, 'logo');
    await manage.updateClub(actor, clubId, {
      ...clubFields(form),
      ...(logo ? { logoUrl: await storeImage(actor.accountId, 'CLUB_LOGO', logo) } : {}),
    });
  });
}

export async function savePayee(clubId: string, form: FormData): Result {
  return act((actor) =>
    manage.updatePayee(
      actor,
      clubId,
      manage.payeeSchema.parse({ upiId: text(form, 'upiId'), upiName: text(form, 'upiName'), acceptsCash: on(form, 'acceptsCash') }),
    ),
  );
}

export async function setListed(clubId: string, listed: boolean): Result {
  return act(async (actor, context) => {
    if (listed) await manage.publishClub(actor, clubId, context);
    else await manage.unpublishClub(actor, clubId);
    return listed ? 'Your club is live. Families can find and join it.' : 'Your club is hidden from new families.';
  });
}

const whole = (form: FormData, key: string) => number(form, key) ?? 0;

export async function saveRules(clubId: string, form: FormData): Result {
  return act(async (actor, context) => {
    const demo = on(form, 'demo');
    const part = on(form, 'partPayment');
    const pause = on(form, 'pause');
    const waitlist = on(form, 'waitlist');
    const groups = on(form, 'batchChat');
    const direct = on(form, 'directChat');
    await manage.updateConfig(
      actor,
      clubId,
      {
        demo: {
          enabled: demo,
          requiredBeforeEnrollment: demo && on(form, 'demoRequired'),
          feePaise: paise(form, 'demoFee'),
          minNoticeHours: whole(form, 'demoNotice'),
        },
        enrollment: {
          batchAssignment: text(form, 'batchAssignment') as 'COACH_ASSIGNED',
          approval: on(form, 'approval') ? 'REQUIRED' : 'AUTO_CONFIRM_ON_PAYMENT',
          trialClassEnabled: on(form, 'trial'),
          trialClassCount: Math.max(1, whole(form, 'trialCount')),
          waitlistEnabled: waitlist,
          ...(waitlist ? { waitlistMaxSize: whole(form, 'waitlistSize') } : {}),
          enforceAgeBand: on(form, 'ageBand'),
          ageBandToleranceYears: whole(form, 'ageTolerance'),
        },
        payments: {
          partPaymentAllowed: part,
          ...(part
            ? {
                partPaymentSplits: whole(form, 'splits'),
                partPaymentGapDays: whole(form, 'gapDays'),
                partPaymentUpfrontBps: whole(form, 'upfront') * 100,
              }
            : {}),
          instalmentGraceDays: whole(form, 'graceDays'),
        },
        pause: {
          allowed: pause,
          ...(pause
            ? {
                maxDaysPerYear: whole(form, 'pauseMax'),
                minDays: whole(form, 'pauseMin'),
                noticeDays: whole(form, 'pauseNotice'),
                proofRequiredAboveDays: whole(form, 'pauseProof'),
                acceptedReasons: (['INJURY', 'ILLNESS', 'TRAVEL', 'OTHER'] as const).filter((reason) => on(form, reason)),
              }
            : {}),
        },
        refunds: {
          carryover: text(form, 'carryover') as 'NEITHER',
          cancellationNoticeDays: whole(form, 'cancelNotice'),
          cancellationRefundBps: whole(form, 'cancelRefund') * 100,
          refundIfNeverAttended: on(form, 'neverAttended'),
          neverAttendedWindowDays: whole(form, 'neverAttendedDays'),
        },
        attendance: {
          lateThresholdMinutes: whole(form, 'lateMinutes'),
          absenteeFollowUpAfterMisses: whole(form, 'misses'),
          absenteeLookbackDays: whole(form, 'lookback'),
          editWindowHours: whole(form, 'editHours'),
          geofenceEnforcement: text(form, 'geofence') as 'OFF',
        },
        communication: {
          chatEnabled: groups || direct,
          batchChatEnabled: groups,
          directChatEnabled: direct,
          memberPostingHours: {
            startMinute: clockToMinute(text(form, 'postFrom') || '00:00'),
            endMinute: clockToMinute(text(form, 'postTo') || '23:59'),
          },
          notificationDefaults: {
            sessionReminders: on(form, 'remindSessions'),
            sessionReminderHoursBefore: Math.max(1, whole(form, 'remindHours')),
            paymentReminders: on(form, 'remindFees'),
          },
        },
      },
      context,
    );
    return 'Rules saved. They apply from now on.';
  });
}

// --- Grounds ----------------------------------------------------------------

export async function saveCentre(clubId: string, centreId: string | null, form: FormData): Result {
  return act(async (actor) => {
    await manage.saveCentre(
      actor,
      clubId,
      centreId,
      manage.centreSchema.parse({
        name: text(form, 'name'),
        address: text(form, 'address'),
        city: text(form, 'city'),
        state: text(form, 'state'),
        pincode: text(form, 'pincode'),
        latitude: text(form, 'latitude') || 0,
        longitude: text(form, 'longitude') || 0,
        geofenceRadiusM: text(form, 'geofenceRadiusM'),
        amenities: list(form, 'amenities'),
        venueId: text(form, 'venueId'),
      }),
    );
    return centreId ? undefined : { go: `/club/${clubId}/centres` };
  });
}

export async function closeCentre(clubId: string, centreId: string): Result {
  return act(async (actor) => {
    await manage.archiveCentre(actor, clubId, centreId);
    return { go: `/club/${clubId}/centres` };
  });
}

// --- Coaches ----------------------------------------------------------------

export async function saveCoach(clubId: string, coachId: string | null, form: FormData): Result {
  return act(async (actor) => {
    assertClubOwner(actor, clubId);
    const photo = await picture(form, 'photo');
    const id = await manage.saveCoach(actor, clubId, coachId, {
      ...manage.coachSchema.parse({
        name: text(form, 'name'),
        phone: text(form, 'phone'),
        email: text(form, 'email'),
        qualification: text(form, 'qualification'),
        bio: text(form, 'bio'),
        centreIds: form.getAll('centreIds').map(String),
        availability: rows(form, 'availability'),
      }),
      ...(photo ? { photoUrl: await storeImage(actor.accountId, 'COACH_PHOTO', photo) } : {}),
    });
    return coachId ? undefined : { go: `/club/${clubId}/coaches/${id}` };
  });
}

export async function coachMyself(clubId: string): Result {
  return act(async (actor) => {
    await manage.coachMyself(actor, clubId);
    return 'You are a coach of this club now.';
  });
}

export async function removeCoach(clubId: string, coachId: string): Result {
  return act(async (actor) => {
    await manage.removeCoach(actor, clubId, coachId);
    return { go: `/club/${clubId}/coaches` };
  });
}

export async function makeCoachLink(clubId: string, coachId: string): Result {
  return act(async (actor) => ({ ok: 'Send this link to the coach.', links: [await inviteCoach(actor, clubId, coachId)] }));
}

// --- Batches ----------------------------------------------------------------

export async function saveBatch(clubId: string, batchId: string | null, form: FormData): Result {
  return act(async (actor) => {
    const saved = await manage.saveBatch(
      actor,
      clubId,
      batchId,
      manage.batchSchema.parse({
        name: text(form, 'name'),
        centreId: text(form, 'centreId'),
        coachId: text(form, 'coachId'),
        mode: text(form, 'mode'),
        type: text(form, 'type'),
        skillLevel: text(form, 'skillLevel'),
        minAge: text(form, 'minAge'),
        maxAge: text(form, 'maxAge'),
        capacity: text(form, 'capacity'),
        entryRules: text(form, 'entryRules'),
        schedule: rows(form, 'schedule'),
      }),
    );
    if (saved.clashes.length > 0) {
      return `Saved, but the ground is already booked on ${saved.clashes.slice(0, 5).map((at) => showDateTime(at)).join('; ')}. Those sessions were left out.`;
    }
    return batchId ? 'Saved. The coming sessions follow the new times.' : { go: `/club/${clubId}/batches/${saved.batchId}` };
  });
}

export async function saveSyllabus(batchId: string, form: FormData): Result {
  return act(async (actor) => {
    await assertCanManageBatch(actor, batchId);
    await manage.saveSyllabus(
      actor,
      batchId,
      manage.syllabusSchema.parse(rows(form, 'modules').filter((row) => String(row.title ?? '').trim())),
    );
  });
}

export async function closeBatch(clubId: string, batchId: string): Result {
  return act(async (actor) => {
    await manage.closeBatch(actor, clubId, batchId);
    return { go: `/club/${clubId}/batches` };
  });
}

// --- Fees -------------------------------------------------------------------

export async function savePackage(clubId: string, packageId: string | null, form: FormData): Result {
  return act(async (actor) => {
    const billingType = text(form, 'billingType');
    await manage.savePackage(
      actor,
      clubId,
      packageId,
      manage.packageSchema.parse({
        tierName: text(form, 'tierName'),
        description: text(form, 'description'),
        batchId: text(form, 'batchId'),
        billingType,
        pricePaise: paise(form, 'price'),
        registrationFeePaise: paise(form, 'registrationFee'),
        creditSessions: billingType === 'CREDIT_PACK' ? number(form, 'creditSessions') : null,
        termMonths: billingType === 'TERM' ? number(form, 'termMonths') : null,
        inclusions: list(form, 'inclusions'),
        partPaymentAllowed: on(form, 'partPaymentAllowed'),
        addOns: rows(form, 'addOns').filter((row) => String(row.name ?? '').trim()),
      }),
    );
    return packageId ? 'Saved. Members pay the new fee from their next renewal.' : { go: `/club/${clubId}/packages` };
  });
}

export async function setOnSale(clubId: string, packageId: string, onSale: boolean): Result {
  return act(async (actor) => {
    await manage.setPackageOnSale(actor, clubId, packageId, onSale);
    return onSale ? 'On sale again.' : 'Off sale. Members who have it keep it.';
  });
}

// --- Inviting and joining ---------------------------------------------------

/** One family a line: a name and a number, in either order. */
function peopleFrom(typed: string) {
  return typed
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const phone = /\+?\d[\d\s-]{8,}\d/.exec(line)?.[0] ?? '';
      const name = line.replace(phone, '').replace(/[,;\t]+/g, ' ').trim();
      if (!phone) throw ApiError.badRequest(`There is no mobile number in “${line}”.`);
      return { name: name || 'Parent', phone };
    });
}

export async function invite(clubId: string, form: FormData): Result {
  return act(async (actor) => {
    const { sent, problems } = await inviteFamilies(
      actor,
      clubId,
      familyInviteSchema.parse({ people: peopleFrom(text(form, 'people')), batchId: text(form, 'batchId') || null }),
    );
    return {
      ok: sent.length > 0 ? `${plural(sent.length, 'link')} ready. Send each family theirs now: links are shown only once.` : undefined,
      error: problems.join(' ') || undefined,
      links: sent,
    };
  });
}

export async function dropInvite(clubId: string, inviteId: string): Result {
  return act((actor) => removeInvite(actor, clubId, inviteId));
}

export async function decide(membershipId: string, approve: boolean, form: FormData): Result {
  return act(async (actor, context) => {
    await answerApplication(actor, { membershipId, approve, reason: text(form, 'reason') || undefined }, context);
    return approve ? 'Approved. The family has been told.' : 'Declined. The family has been told.';
  });
}

export async function place(requestId: string, form: FormData): Result {
  return act(async (actor, context) => {
    const [batchId = '', packageId] = text(form, 'choice').split(':');
    if (!batchId) throw ApiError.badRequest('Choose a batch.');
    await placePlayer(actor, requestId, { batchId, packageId: packageId || undefined }, context);
    return 'Done. The family can finish joining.';
  });
}

export async function offerPlace(clubId: string, waitlistEntryId: string): Result {
  return act(async (actor, context) => {
    await ownWaitlistEntry(actor, clubId, waitlistEntryId);
    await promoteFromWaitlist({ waitlistEntryId, actorAccountId: actor.accountId, context });
    return 'The place is kept for two days.';
  });
}

async function ownWaitlistEntry(actor: Actor, clubId: string, id: string): Promise<void> {
  assertClubOwner(actor, clubId);
  if ((await prisma.waitlistEntry.count({ where: { id, batch: { clubId } } })) === 0) throw ApiError.notFound('Waitlist entry');
}

export async function dropFromWaitlist(entryId: string): Result {
  return act((actor) => removeFromWaitlist(actor, entryId));
}

// --- ID checks --------------------------------------------------------------

export async function findIdCheck(clubId: string, form: FormData): Result {
  return act(async (actor) => {
    const code = text(form, 'code').replace(/\s/g, '');
    const { parentName, playerName } = await lookUpCheck(actor, clubId, code);
    return { ok: `${parentName}, for ${playerName}. Look at the ID: the name must be ${parentName}.` };
  });
}

export async function confirmId(clubId: string, form: FormData): Result {
  return act(async (actor, context) => {
    const { parentName, playerName } = await confirmIdCheck(
      actor,
      confirmCheckSchema.parse({ clubId, code: text(form, 'code').replace(/\s/g, ''), documentType: text(form, 'documentType') }),
      context,
    );
    return `Done. ${parentName}’s consent for ${playerName} is on record.`;
  });
}

// --- Demos ------------------------------------------------------------------

export async function addDemos(clubId: string, form: FormData): Result {
  return act(async (actor) => {
    const count = await manage.addDemoSlots(actor, clubId, {
      centreId: text(form, 'centreId'),
      startsAt: moment(form, 'day', 'from'),
      endsAt: moment(form, 'day', 'to'),
      capacity: number(form, 'capacity') ?? 1,
      weeks: number(form, 'weeks') ?? 1,
    });
    return `${plural(count, 'demo time')} added.`;
  });
}

export async function dropDemo(clubId: string, slotId: string): Result {
  return act((actor) => manage.removeDemoSlot(actor, clubId, slotId));
}

const ratingsOf = (form: FormData) =>
  Object.fromEntries(
    [...form.entries()]
      .filter(([key, value]) => key.startsWith('skill:') && value !== '')
      .map(([key, value]) => [key.slice(6), Number(value)]),
  );

export async function demoFeedback(demoId: string, form: FormData): Result {
  return act(async (actor, context) => {
    const [batchId, packageId] = text(form, 'choice').split(':');
    await recordDemoFeedback(
      actor,
      demoId,
      demoFeedbackSchema.parse({
        status: on(form, 'missed') ? 'NO_SHOW' : 'COMPLETED',
        coachFeedback: text(form, 'coachFeedback'),
        skillRatings: ratingsOf(form),
        recommendedBatchId: batchId || undefined,
        recommendedPackageId: packageId || undefined,
      }),
      context,
    );
    return 'Saved. The family has been told.';
  });
}

// --- Sessions ---------------------------------------------------------------

export async function extraSession(form: FormData): Result {
  return act(async (actor, context) => {
    const session = await addSession(
      actor,
      {
        batchId: text(form, 'batchId'),
        centreId: text(form, 'centreId') || undefined,
        startsAt: moment(form, 'day', 'from'),
        endsAt: moment(form, 'day', 'to'),
        syllabusModule: text(form, 'topic') || undefined,
      },
      context,
    );
    return `Added for ${showDateTime(session.startsAt)}. The families have been told.`;
  });
}

export async function moveSession(sessionId: string, form: FormData): Result {
  return act(async (actor, context) => {
    await updateSession(
      actor,
      sessionId,
      {
        startsAt: moment(form, 'day', 'from'),
        endsAt: moment(form, 'day', 'to'),
        centreId: text(form, 'centreId'),
        coachId: text(form, 'coachId') || null,
      },
      context,
    );
    return 'Saved. If the time or ground changed, the families have been told.';
  });
}

export async function writeSession(sessionId: string, form: FormData): Result {
  return act(async (actor, context) => {
    await updateSession(
      actor,
      sessionId,
      { syllabusModule: text(form, 'syllabusModule') || null, notes: text(form, 'notes') || null },
      context,
    );
  });
}

export async function callOff(sessionId: string, form: FormData): Result {
  return act(async (actor, context) => {
    await cancelSession(actor, sessionId, text(form, 'reason'), context);
    return 'Called off. The families have been told.';
  });
}

export async function markAttendance(sessionId: string, form: FormData): Result {
  return act(async (actor, context) => {
    const { clubId } = await assertCanManageSession(actor, sessionId);
    const at = new Date().toISOString();
    const entries = [...form.entries()]
      .filter(([key, value]) => key.startsWith('mark:') && value !== '')
      .map(([key, value]) => ({
        playerProfileId: key.slice(5),
        status: String(value) as AttendanceMark,
        recordedAtDevice: at,
        clientMutationId: crypto.randomUUID(),
      }));
    if (entries.length === 0) throw ApiError.badRequest('Mark at least one player.');
    const result = await syncAttendance({
      sessionId,
      coachId: actor.coachIdByClub[clubId] ?? null,
      actorAccountId: actor.accountId,
      entries,
      context,
    });
    const refused = result.rejected.length;
    return refused > 0
      ? { error: `${plural(refused, 'mark')} could not be saved. ${result.rejected[0]!.reason}` }
      : 'Attendance saved.';
  });
}

// --- Members ----------------------------------------------------------------

async function ownMembership(actor: Actor, membershipId: string): Promise<void> {
  const membership = await prisma.membership.findUnique({
    where: { id: membershipId },
    select: { batch: { select: { clubId: true } } },
  });
  if (!membership) throw ApiError.notFound('Membership');
  assertClubOwner(actor, membership.batch.clubId);
}

export async function moveMember(membershipId: string, form: FormData): Result {
  return act(async (actor, context) => {
    await ownMembership(actor, membershipId);
    await moveToBatch({ membershipId, batchId: text(form, 'batchId'), actorAccountId: actor.accountId, context });
    return 'Moved. The family has been told.';
  });
}

export async function endMember(membershipId: string, form: FormData): Result {
  return act(async (actor, context) => {
    await ownMembership(actor, membershipId);
    const { verdict } = await cancelMembership({
      membershipId,
      actorAccountId: actor.accountId,
      reason: text(form, 'reason') || undefined,
      endNow: on(form, 'now'),
      context,
    });
    return verdict.summary;
  });
}

export async function pauseMember(membershipId: string, form: FormData): Result {
  return act(async (actor, context) => {
    await ownMembership(actor, membershipId);
    const verdict = await pauseMembership({
      membershipId,
      actorAccountId: actor.accountId,
      reason: text(form, 'reason') as 'INJURY',
      startDate: dayOf(form, 'from'),
      endDate: dayOf(form, 'until'),
      hasProof: on(form, 'proof'),
      context,
    });
    return verdict.summary;
  });
}

export async function resumeMember(membershipId: string): Result {
  return act(async (actor, context) => {
    await ownMembership(actor, membershipId);
    await resumeMembership({ membershipId, actorAccountId: actor.accountId, context });
    return 'Training again from today.';
  });
}

export async function writeReport(playerId: string, form: FormData): Result {
  return act(async (actor, context) => {
    const publish = on(form, 'publish');
    await writeAssessment(
      actor,
      playerId,
      assessmentSchema.parse({
        batchId: text(form, 'batchId'),
        period: text(form, 'period'),
        skillRatings: ratingsOf(form),
        notes: text(form, 'notes'),
        publish,
      }),
      context,
    );
    return publish ? 'Sent to the family.' : 'Saved as a draft. Only staff can see it.';
  });
}

export async function sendReport(assessmentId: string): Result {
  return act(async (actor, context) => {
    await publishAssessment(actor, assessmentId, context);
    return 'Sent to the family.';
  });
}

// --- Money ------------------------------------------------------------------

export async function confirmMoney(paymentId: string, form: FormData): Result {
  return act(async (actor, context) => {
    const method = text(form, 'method');
    await confirmPayment(
      actor,
      paymentId,
      { method: (method || undefined) as 'UPI' | undefined, reference: text(form, 'reference') || undefined },
      context,
    );
    return 'Confirmed.';
  });
}

export async function refuseMoney(paymentId: string, form: FormData): Result {
  return act(async (actor, context) => {
    await rejectPayment(actor, paymentId, text(form, 'reason') || 'Ask the club about it.', context);
    return 'The family has been told it did not arrive.';
  });
}

export async function takeMoney(target: { instalmentId?: string; demoBookingId?: string; bookingId?: string }, form: FormData): Result {
  return act(async (actor, context) => {
    await recordPayment(
      actor,
      recordPaymentSchema.parse({ ...target, method: text(form, 'method'), reference: text(form, 'reference') || undefined }),
      context,
    );
    return 'Payment recorded. The family has the receipt.';
  });
}

// --- Messages ---------------------------------------------------------------

export async function say(threadId: string, form: FormData): Result {
  return act(async (actor) => {
    await postMessage(actor, threadId, { body: text(form, 'body') });
    return {};
  });
}

export async function unsay(messageId: string): Result {
  return act(async (actor) => {
    await removeMessage(actor, messageId);
    return {};
  });
}

export async function writeTo(clubId: string, accountId: string): Result {
  return act(async (actor) => {
    const { threadId } = await openDirectThread(actor, { clubId, accountId });
    return { go: `/club/${clubId}/messages/${threadId}` };
  });
}
