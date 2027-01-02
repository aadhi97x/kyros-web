/**
 * The API contract shared by kyros-web and kyros-app.
 *
 * This file is the single definition of what the mobile app may rely on. It is
 * copied verbatim into kyros-app by that repo's `npm run contract:sync`, so:
 *
 *   - import nothing except `zod`;
 *   - describe what travels over the wire (dates are ISO strings, not `Date`);
 *   - change it here, never in the app's copy.
 *
 * `tests/integration/contract.test.ts` calls every endpoint below against a
 * real database and parses the response with these schemas, so a handler that
 * drifts from the contract fails here before it can break the app.
 */

import { z } from 'zod';

const id = z.string().min(1);
const isoDate = z.string().datetime();
const paise = z.number().int();

const named = z.object({ id, name: z.string() });

// ---------------------------------------------------------------------------
// Shared vocabulary
// ---------------------------------------------------------------------------

export const apiErrorCodeSchema = z.enum([
  'BAD_REQUEST',
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'TOKEN_EXPIRED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'OTP_INVALID',
  'OTP_EXPIRED',
  'OTP_ATTEMPTS_EXCEEDED',
  'CONSENT_REQUIRED',
  'CONSENT_WITHDRAWN',
  'ENROLLMENT_STEP_INVALID',
  'BATCH_AT_CAPACITY',
  'WAITLIST_FULL',
  'PAYMENT_FAILED',
  'POLICY_VIOLATION',
  'SLOT_UNAVAILABLE',
  'CONFIG_INVALID',
  'INTERNAL',
]);

export const accountRoleSchema = z.enum([
  'MEMBER',
  'CLUB_OWNER',
  'COACH',
  'VENUE_OWNER',
  'PLATFORM_ADMIN',
]);

export const accountTypeSchema = z.enum(['GUARDIAN', 'ADULT_PLAYER', 'UNSET']);
export const trainingModeSchema = z.enum(['ACADEMY', 'CREDITS']);
export const callToActionSchema = z.enum(['BOOK_DEMO', 'START_TRIAL', 'ENROLL']);
export const attendanceMarkSchema = z.enum(['PRESENT', 'ABSENT', 'LATE', 'EXCUSED']);
export const verificationMethodSchema = z.enum(['DIGILOCKER', 'MOCK', 'MANUAL_OFFLINE']);

export const membershipStatusSchema = z.enum([
  'PENDING_APPROVAL',
  'PENDING_PAYMENT',
  'ACTIVE',
  'WAITLISTED',
  'PAUSED',
  'CANCELLED',
  'EXPIRED',
]);

const scheduleSlotSchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  startMinute: z.number().int(),
  endMinute: z.number().int(),
});

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export const authAccountSchema = z.object({
  id,
  name: z.string(),
  phone: z.string(),
  /** The main role. Use `roles` to decide what to show. */
  role: accountRoleSchema,
  roles: z.array(accountRoleSchema),
  type: accountTypeSchema,
  needsAccountType: z.boolean(),
});

export const authTokensSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: isoDate,
});

export const authSessionSchema = authTokensSchema.extend({ account: authAccountSchema });

export const otpChallengeSchema = z.object({
  challengeId: id,
  expiresAt: isoDate,
  /** Present only while the API runs in dev mode. */
  devCode: z.string().optional(),
});

export const signupResponseSchema = z.object({
  accountId: id,
  requiresClaim: z.boolean(),
  /** Null while phone numbers are not checked by code; `session` is set then. */
  otp: otpChallengeSchema.nullable(),
  session: authSessionSchema.nullable(),
  message: z.string().optional(),
});

/** Password accepted, but the phone number was never verified. */
export const loginNeedsVerificationSchema = otpChallengeSchema.extend({
  requiresVerification: z.literal(true),
});

/** Answer to `useOtp: true`. */
export const loginOtpSentSchema = otpChallengeSchema.extend({
  otpSent: z.literal(true),
});

export const loginResponseSchema = z.union([
  authSessionSchema,
  loginNeedsVerificationSchema,
  loginOtpSentSchema,
]);

export const accountSummarySchema = z.object({
  id,
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string(),
  /** The main role. Use `roles` to decide what to show. */
  role: accountRoleSchema,
  roles: z.array(accountRoleSchema),
  type: accountTypeSchema,
  walletBalancePaise: paise,
  unreadNotifications: z.number().int(),
  notificationPrefs: z.object({
    sessions: z.boolean(),
    payments: z.boolean(),
    attendance: z.boolean(),
    reports: z.boolean(),
  }),
  /** The club whose join link this person opened, until they join it. */
  invitation: z
    .object({ club: named, batchId: id.nullable(), packageId: id.nullable() })
    .nullable(),
});

export const uploadedFileSchema = z.object({ file: z.string(), url: z.string() });

// ---------------------------------------------------------------------------
// Players & consent
// ---------------------------------------------------------------------------

export const playerConsentSummarySchema = z.object({
  required: z.boolean(),
  satisfied: z.boolean(),
  activeScopes: z.array(z.string()),
  missingRequiredScopes: z.array(z.string()),
  grantedAt: isoDate.nullable(),
});

export const playerProfileSchema = z.object({
  id,
  fullName: z.string(),
  dateOfBirth: isoDate,
  ageYears: z.number().int(),
  gender: z.string(),
  photoUrl: z.string().nullable(),
  positions: z.array(z.string()),
  preferredFoot: z.string().nullable(),
  isMinor: z.boolean(),
  status: z.enum(['ACTIVE', 'ARCHIVED']),
  joinDate: isoDate,
  consent: playerConsentSummarySchema,
  memberships: z.array(
    z.object({
      id,
      status: membershipStatusSchema,
      batch: named.extend({ club: named }),
    }),
  ),
});

export const playerCreatedSchema = z.object({
  id,
  fullName: z.string(),
  isMinor: z.boolean(),
  dateOfBirth: isoDate,
  ageYears: z.number().int(),
  requiresConsent: z.boolean(),
});

export const playerDetailSchema = z.object({
  id,
  fullName: z.string(),
  dateOfBirth: isoDate,
  ageYears: z.number().int(),
  gender: z.string(),
  photoUrl: z.string().nullable(),
  positions: z.array(z.string()),
  preferredFoot: z.string().nullable(),
  heightCm: z.number().int().nullable(),
  weightKg: z.number().int().nullable(),
  medicalNotes: z.string().nullable(),
  emergencyName: z.string().nullable(),
  emergencyPhone: z.string().nullable(),
  emergencyRelation: z.string().nullable(),
  isMinor: z.boolean(),
  status: z.enum(['ACTIVE', 'ARCHIVED']),
});

const reportSchema = z.object({
  id,
  period: z.enum(['SESSION', 'MONTHLY', 'QUARTERLY', 'ANNUAL']),
  skillRatings: z.record(z.string(), z.number()),
  notes: z.string().nullable(),
  publishedAt: isoDate.nullable(),
  createdAt: isoDate,
});

const attendanceRowSchema = z.object({
  sessionId: id,
  startsAt: isoDate,
  batchName: z.string(),
  status: attendanceMarkSchema,
});

export const playerProgressSchema = z.object({
  attendance: z.object({
    attended: z.number().int(),
    missed: z.number().int(),
    excused: z.number().int(),
    percent: z.number().int().nullable(),
    recent: z.array(attendanceRowSchema),
  }),
  reports: z.array(reportSchema.extend({ coachName: z.string(), clubName: z.string() })),
});

/** A code the parent shows at the club together with their ID. */
export const idCheckSchema = z.object({
  requestId: id,
  code: z.string(),
  clubName: z.string(),
  expiresAt: isoDate,
});
export const idCheckPeopleSchema = z.object({ parentName: z.string(), playerName: z.string() });

export const consentPurposeSchema = z.object({
  scope: z.string(),
  label: z.string(),
  explanation: z.string(),
  required: z.boolean(),
  dataCollected: z.array(z.string()),
  retention: z.string(),
});

export const consentScreenDataSchema = z.object({
  status: z.object({
    satisfied: z.boolean(),
    activeScopes: z.array(z.string()),
    missingRequiredScopes: z.array(z.string()),
    recordId: id.nullable(),
    grantedAt: isoDate.nullable(),
    verificationMethod: z.string().nullable(),
  }),
  noticeVersion: z.string(),
  purposes: z.array(consentPurposeSchema),
  verificationMethod: verificationMethodSchema,
  waitingCheck: idCheckSchema.nullable(),
});

export const consentGrantedSchema = z.object({
  recordId: id,
  scopes: z.array(z.string()),
  noticeVersion: z.string(),
  noticeText: z.string(),
  verifiedAt: isoDate,
});

export const verificationStartSchema = z.object({
  method: verificationMethodSchema,
  requestId: id,
  /**
   * True for DigiLocker: the parent leaves for the provider and returns via a
   * `kyros://consent-callback` deep link once the server has finished the token
   * exchange. False for mock and manual-offline, which complete in-app.
   */
  isRedirectFlow: z.boolean(),
  redirectUrl: z.string().nullable(),
  instruction: z.string().nullable(),
  expiresAt: isoDate,
});

export const verificationCompleteSchema = z.object({
  requestId: id,
  verified: z.boolean(),
  method: verificationMethodSchema,
  verifiedAt: isoDate,
  note: z.string().nullable(),
});

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export const catalogCardSchema = z.object({
  batchId: id,
  batchName: z.string(),
  clubId: id,
  clubName: z.string(),
  clubLogoUrl: z.string().nullable(),
  centreId: id,
  centreName: z.string(),
  city: z.string(),
  distanceKm: z.number().nullable(),
  mode: trainingModeSchema,
  batchType: z.string(),
  skillLevel: z.string(),
  minAge: z.number().int(),
  maxAge: z.number().int(),
  capacity: z.number().int(),
  spotsLeft: z.number().int(),
  hasSpace: z.boolean(),
  fromPricePaise: paise.nullable(),
  billingType: z.string().nullable(),
  rating: z.number(),
  ratingCount: z.number().int(),
  schedule: z.array(scheduleSlotSchema),
  amenities: z.array(z.string()),
  callToAction: callToActionSchema,
});

/** The member-facing slice of a club's config — see spec 3.2. */
export const memberFacingConfigSchema = z.object({
  demoEnabled: z.boolean(),
  demoFeePaise: paise,
  demoRequiredBeforeEnrollment: z.boolean(),
  demoBookingWindowDays: z.number(),
  demoMinNoticeHours: z.number(),
  batchAssignment: z.enum(['COACH_ASSIGNED', 'MEMBER_SELF_SELECT']),
  memberPicksBatch: z.boolean(),
  approvalRequired: z.boolean(),
  trialClassEnabled: z.boolean(),
  trialClassCount: z.number().int(),
  waitlistEnabled: z.boolean(),
  partPaymentAllowed: z.boolean(),
  partPaymentSplits: z.number().int(),
  partPaymentUpfrontBps: z.number().int(),
  chatEnabled: z.boolean(),
  batchChatEnabled: z.boolean(),
  directChatEnabled: z.boolean(),
  pauseAllowed: z.boolean(),
  pauseMinDays: z.number(),
  pauseMaxDaysPerYear: z.number(),
  pauseNoticeDays: z.number(),
  pauseAcceptedReasons: z.array(z.string()),
  carryover: z.enum(['CARRYOVER_CREDIT', 'ADJUST_NEXT_MONTH', 'NEITHER']),
  refundIfNeverAttended: z.boolean(),
  neverAttendedWindowDays: z.number(),
  cancellationNoticeDays: z.number(),
  registrationFeeRefundable: z.boolean(),
  parentVerificationMethod: z.string(),
});

export const packageAddOnSchema = z.object({
  id,
  name: z.string(),
  pricePaise: paise,
  mandatory: z.boolean(),
  oneTime: z.boolean(),
});

export const clubPackageSchema = z.object({
  id,
  tierName: z.string(),
  description: z.string().nullable(),
  mode: trainingModeSchema,
  billingType: z.string(),
  pricePaise: paise,
  registrationFeePaise: paise,
  creditSessions: z.number().int().nullable(),
  termMonths: z.number().int().nullable(),
  inclusions: z.array(z.string()),
  partPaymentAllowed: z.boolean(),
  addOns: z.array(packageAddOnSchema),
});

export const clubBatchSchema = z.object({
  id,
  name: z.string(),
  mode: trainingModeSchema,
  type: z.string(),
  minAge: z.number().int(),
  maxAge: z.number().int(),
  skillLevel: z.string(),
  capacity: z.number().int(),
  activeCount: z.number().int(),
  spotsLeft: z.number().int(),
  entryRules: z.string().nullable(),
  schedule: z.array(scheduleSlotSchema),
  coach: named
    .extend({ photoUrl: z.string().nullable(), qualification: z.string().nullable() })
    .nullable(),
  centre: named,
  packages: z.array(clubPackageSchema),
});

export const clubDetailSchema = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  logoUrl: z.string().nullable(),
  description: z.string().nullable(),
  contactEmail: z.string().nullable(),
  contactPhone: z.string().nullable(),
  rating: z.number(),
  ratingCount: z.number().int(),
  trainingMode: z.string(),
  centres: z.array(
    named.extend({
      address: z.string(),
      city: z.string(),
      latitude: z.number(),
      longitude: z.number(),
      amenities: z.array(z.string()),
    }),
  ),
  batches: z.array(clubBatchSchema),
  config: memberFacingConfigSchema,
  callToAction: callToActionSchema,
});

export const myClubSchema = named.extend({
  slug: z.string(),
  logoUrl: z.string().nullable(),
  status: z.string(),
  setupStep: z.number().int(),
  trainingMode: z.string(),
  access: z.enum(['OWNER', 'COACH']),
});

export const clubReviewsSchema = z.object({
  canReview: z.boolean(),
  reviews: z.array(
    z.object({
      id,
      rating: z.number().int(),
      comment: z.string().nullable(),
      authorName: z.string(),
      mine: z.boolean(),
      createdAt: isoDate,
    }),
  ),
});
export const reviewSavedSchema = z.object({
  rating: z.number().int(),
  comment: z.string().nullable(),
});

// ---------------------------------------------------------------------------
// Enrollment
// ---------------------------------------------------------------------------

export const enrollmentStepSchema = z.enum([
  'CONSENT_REQUIRED',
  'BOOK_DEMO',
  'AWAITING_DEMO',
  'AWAITING_DEMO_FEEDBACK',
  'POST_DEMO_REVIEW',
  'AWAITING_BATCH_ASSIGNMENT',
  'SELECT_BATCH',
  'SELECT_PACKAGE',
  'AGE_BAND_MISMATCH',
  'OFFER_WAITLIST',
  'CAPACITY_BLOCKED',
  'WAITLISTED',
  'TRIAL_AVAILABLE',
  'PAYMENT',
  'PAYMENT_INSTALMENTS_PENDING',
  'AWAITING_APPROVAL',
  'REJECTED',
  'ACTIVE',
]);

export const enrollmentActionSchema = z.enum([
  'GRANT_CONSENT',
  'BOOK_DEMO',
  'CANCEL_DEMO',
  'ACKNOWLEDGE_DEMO_REVIEW',
  'SELECT_BATCH',
  'SELECT_PACKAGE',
  'CHANGE_BATCH',
  'JOIN_WAITLIST',
  'DECLINE_WAITLIST',
  'LEAVE_WAITLIST',
  'START_TRIAL',
  'SKIP_TRIAL',
  'PAY_FULL',
  'PAY_INSTALMENT',
  'REQUEST_PLACEMENT',
  'CONTACT_CLUB',
  'BROWSE_OTHER_BATCHES',
  'NONE',
]);

export const enrollmentDecisionSchema = z.object({
  step: enrollmentStepSchema,
  reason: z.string(),
  completed: z.array(enrollmentStepSchema),
  availableActions: z.array(enrollmentActionSchema),
  terminal: z.boolean(),
  remainingSteps: z.array(enrollmentStepSchema),
  /** What is chosen so far, by the family or by the club. */
  batchId: id.nullable(),
  packageId: id.nullable(),
  membershipId: id.nullable(),
  demo: z
    .object({
      id,
      status: z.string(),
      scheduledAt: isoDate,
      coachFeedback: z.string().nullable(),
      skillRatings: z.record(z.string(), z.number()).nullable(),
      recommendedBatchId: id.nullable(),
      recommendedPackageId: id.nullable(),
      feePaise: paise,
      feeStatus: z.enum(['NONE', 'OWED', 'PENDING', 'SUCCEEDED']),
      coachName: z.string().nullable(),
    })
    .nullable(),
});

export const trialSessionSchema = z.object({
  id,
  startsAt: isoDate,
  endsAt: isoDate,
  centre: named,
});
export const trialBookedSchema = z.object({ trialId: id, startsAt: isoDate });

export const enrollmentCreatedSchema = z.object({
  membershipId: id,
  status: membershipStatusSchema,
  totalPaise: paise,
  instalmentCount: z.number().int(),
});

export const waitlistJoinedSchema = z.object({
  position: z.number().int(),
  message: z.string(),
});

// ---------------------------------------------------------------------------
// Memberships
// ---------------------------------------------------------------------------

export const membershipPoliciesSchema = z.object({
  pauseAllowed: z.boolean(),
  pauseMinDays: z.number(),
  pauseMaxDaysPerYear: z.number(),
  pauseNoticeDays: z.number(),
  pauseAcceptedReasons: z.array(z.string()),
  carryover: z.string(),
  cancellationNoticeDays: z.number(),
  refundIfNeverAttended: z.boolean(),
});

export const membershipSchema = z.object({
  id,
  status: membershipStatusSchema,
  startDate: isoDate.nullable(),
  endDate: isoDate.nullable(),
  currentPeriodEnd: isoDate.nullable(),
  /** Set once it has been cancelled and is running out its notice. */
  endsOn: isoDate.nullable(),
  totalPaise: paise,
  paidPaise: paise,
  outstandingPaise: paise,
  isPartPayment: z.boolean(),
  creditsRemaining: z.number().int().nullable(),
  package: z.object({
    id,
    tierName: z.string(),
    pricePaise: paise,
    billingType: z.string(),
    creditSessions: z.number().int().nullable(),
  }),
  batch: named.extend({ mode: trainingModeSchema, centre: named.extend({ city: z.string() }) }),
  club: named.extend({ logoUrl: z.string().nullable() }),
  instalments: z.array(
    z.object({
      id,
      sequence: z.number().int(),
      kind: z.enum(['INSTALMENT', 'RENEWAL', 'UPGRADE', 'CREDITS']),
      label: z.string(),
      amountPaise: paise,
      creditPaise: paise,
      dueDate: isoDate,
      paidAt: isoDate.nullable(),
      overdue: z.boolean(),
      /** The family says it is paid and the club has not confirmed it yet. */
      beingChecked: z.boolean(),
    }),
  ),
  pauseHistory: z.array(
    z.object({
      id,
      startDate: isoDate,
      endDate: isoDate,
      reason: z.string(),
      resumedAt: isoDate.nullable(),
    }),
  ),
  policies: membershipPoliciesSchema,
});

export const membershipsResponseSchema = z.object({
  walletBalancePaise: paise,
  players: z.array(
    z.object({
      id,
      fullName: z.string(),
      photoUrl: z.string().nullable(),
      memberships: z.array(membershipSchema),
    }),
  ),
  /** Started at a club and not a member there yet, so that nobody loses their place. */
  joining: z.array(
    z.object({
      clubId: id,
      clubName: z.string(),
      playerId: id,
      playerName: z.string(),
      step: z.enum(['DEMO_BOOKED', 'DEMO_DONE', 'WAITLIST']),
      /** When the demo is or was; null on a waitlist. */
      at: isoDate.nullable(),
    }),
  ),
});

export const cancelResultSchema = z.object({
  effectiveDate: isoDate,
  refundPaise: paise,
  creditPaise: paise,
  summary: z.string(),
});

export const pauseResultSchema = z.object({
  pauseDays: z.number().int(),
  creditPaise: paise,
  extendedByDays: z.number().int(),
  summary: z.string(),
});

export const packageChoiceSchema = z.object({
  packageId: id,
  tierName: z.string(),
  description: z.string().nullable(),
  pricePaise: paise,
  billingType: z.string(),
  inclusions: z.array(z.string()),
  movesToBatch: named.nullable(),
  hasSpace: z.boolean(),
  amountDuePaise: paise,
  creditDuePaise: paise,
  summary: z.string(),
});

export const packageChangedSchema = z.object({
  applied: z.boolean(),
  instalmentId: id.nullable(),
  amountDuePaise: paise,
  summary: z.string(),
});

export const creditsChargeSchema = z.object({
  instalmentId: id,
  amountDuePaise: paise,
  credits: z.number().int(),
});

// ---------------------------------------------------------------------------
// The family's schedule
// ---------------------------------------------------------------------------

export const scheduleEntrySchema = z.object({
  sessionId: id,
  startsAt: isoDate,
  endsAt: isoDate,
  cancelled: z.boolean(),
  cancelReason: z.string().nullable(),
  topic: z.string().nullable(),
  batch: named,
  club: named,
  centre: named.extend({ address: z.string(), latitude: z.number(), longitude: z.number() }),
  coachName: z.string().nullable(),
  player: z.object({ id, fullName: z.string() }),
  membershipId: id.nullable(),
  attendance: z.enum(['GOING', 'AWAY', 'BOOKED', 'CAN_BOOK', 'FULL', 'NO_CREDITS', 'TRIAL']),
});

export const seatBookedSchema = z.object({ creditsRemaining: z.number().int() });
export const seatReleasedSchema = z.object({ creditReturned: z.boolean() });

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

export const payMethodSchema = z.enum(['ONLINE', 'UPI', 'CASH', 'BANK_TRANSFER']);

export const paymentOptionsSchema = z.object({
  label: z.string(),
  payeeName: z.string(),
  amountPaise: paise,
  online: z.boolean(),
  /** `link` opens any UPI app with everything filled in. */
  upi: z.object({ id: z.string(), name: z.string(), link: z.string() }).nullable(),
  cash: z.boolean(),
  waiting: z
    .object({
      method: z.string().nullable(),
      reference: z.string().nullable(),
      claimedAt: isoDate.nullable(),
    })
    .nullable(),
  refusedReason: z.string().nullable(),
});

export const paymentStartedSchema = z.object({
  paymentId: id,
  status: z.string(),
  amountPaise: paise,
  /** The page to open for paying online. */
  checkoutUrl: z.string().nullable(),
});

export const paymentsResponseSchema = z.object({
  walletBalancePaise: paise,
  payments: z.array(
    z.object({
      id,
      type: z.string(),
      status: z.string(),
      method: z.string().nullable(),
      reference: z.string().nullable(),
      amountPaise: paise,
      paidAt: isoDate.nullable(),
      createdAt: isoDate,
      failureReason: z.string().nullable(),
      payeeName: z.string(),
      playerName: z.string().nullable(),
      receiptUrl: z.string().nullable(),
    }),
  ),
  walletEntries: z.array(
    z.object({
      id,
      amountPaise: paise,
      description: z.string(),
      balanceAfterPaise: paise,
      createdAt: isoDate,
    }),
  ),
});

// ---------------------------------------------------------------------------
// Turfs
// ---------------------------------------------------------------------------

export const venueCardSchema = named.extend({
  city: z.string(),
  address: z.string(),
  photoUrl: z.string().nullable(),
  surface: z.string(),
  sizeLabel: z.string().nullable(),
  hourlyRatePaise: paise,
  amenities: z.array(z.string()),
  rating: z.number(),
  ratingCount: z.number().int(),
  distanceKm: z.number().nullable(),
});

export const venueDetailSchema = venueCardSchema.extend({
  description: z.string().nullable(),
  latitude: z.number(),
  longitude: z.number(),
  photos: z.array(z.string()),
  slotMinutes: z.number().int(),
  cancellationHours: z.number().int(),
  autoConfirm: z.boolean(),
  bookingWindowDays: z.number().int(),
  day: z.string(),
  slots: z.array(z.object({ startsAt: isoDate, endsAt: isoDate, free: z.boolean() })),
  reviews: z.array(
    z.object({
      id,
      rating: z.number().int(),
      comment: z.string().nullable(),
      authorName: z.string(),
      createdAt: isoDate,
    }),
  ),
});

export const bookingHeldSchema = z.object({
  id,
  amountPaise: paise,
  holdExpiresAt: isoDate.nullable(),
});

export const bookingSchema = z.object({
  id,
  startsAt: isoDate,
  endsAt: isoDate,
  status: z.enum(['HELD', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'EXPIRED']),
  amountPaise: paise,
  holdExpiresAt: isoDate.nullable(),
  cancellationReason: z.string().nullable(),
  paid: z.boolean(),
  payment: z.enum(['PAID', 'AT_GROUND', 'BEING_CHECKED', 'OWED']),
  venue: named.extend({
    address: z.string(),
    city: z.string(),
    latitude: z.number(),
    longitude: z.number(),
  }),
  freeCancelUntil: isoDate,
  canCancel: z.boolean(),
});

export const bookingCancelledSchema = z.object({ refundPaise: paise });

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export const notificationSchema = z.object({
  id,
  type: z.string(),
  title: z.string(),
  body: z.string(),
  /** Ids to open the right screen with, such as `clubId` or `membershipId`. */
  data: z.record(z.string(), z.string()),
  player: z.object({ id, fullName: z.string() }).nullable(),
  readAt: isoDate.nullable(),
  createdAt: isoDate,
});

// ---------------------------------------------------------------------------
// Coach
// ---------------------------------------------------------------------------

export const rosterEntrySchema = z.object({
  playerProfileId: id,
  fullName: z.string(),
  photoUrl: z.string().nullable(),
  positions: z.array(z.string()),
  medicalNotes: z.string().nullable(),
  kind: z.enum(['MEMBER', 'TRIAL']),
  paused: z.boolean(),
  /** False for somebody away, or who has not booked this session. */
  expected: z.boolean(),
  currentMark: attendanceMarkSchema.nullable(),
});

export const coachSessionSchema = z.object({
  id,
  startsAt: isoDate,
  endsAt: isoDate,
  status: z.string(),
  cancelReason: z.string().nullable(),
  syllabusModule: z.string().nullable(),
  /** The batch's topics to choose from. */
  syllabus: z.array(z.string()),
  notes: z.string().nullable(),
  /** When a coach can no longer mark it; null for the owner, who always can. */
  marksCloseAt: isoDate.nullable(),
  batch: named.extend({ mode: trainingModeSchema }),
  club: named,
  centre: named.extend({
    address: z.string(),
    latitude: z.number(),
    longitude: z.number(),
    geofenceRadiusM: z.number(),
  }),
  coach: named.nullable(),
  checkedInAt: isoDate.nullable(),
  attendanceComplete: z.boolean(),
  roster: z.array(rosterEntrySchema),
});

export const checkInResultSchema = z.object({
  accepted: z.boolean(),
  distanceM: z.number(),
  flagged: z.boolean(),
  minutesLate: z.number().nullable(),
});

export const attendanceSyncResultSchema = z.object({
  applied: z.number().int(),
  duplicates: z.number().int(),
  superseded: z.number().int(),
  rejected: z.array(z.object({ clientMutationId: z.string(), reason: z.string() })),
  /** Exactly the queue items the device may drop. */
  acknowledgedMutationIds: z.array(z.string()),
});

export const coachBatchSchema = named.extend({
  mode: trainingModeSchema,
  club: named,
  centre: named,
  capacity: z.number().int(),
  schedule: z.array(scheduleSlotSchema),
  syllabus: z.array(z.object({ title: z.string(), detail: z.string() })),
  packages: z.array(z.object({ id, tierName: z.string() })),
  players: z.array(
    z.object({
      id,
      fullName: z.string(),
      ageYears: z.number().int(),
      photoUrl: z.string().nullable(),
      paused: z.boolean(),
    }),
  ),
});

export const staffPlayerSchema = z.object({
  id,
  fullName: z.string(),
  dateOfBirth: isoDate,
  ageYears: z.number().int(),
  isMinor: z.boolean(),
  positions: z.array(z.string()),
  preferredFoot: z.string().nullable(),
  heightCm: z.number().int().nullable(),
  weightKg: z.number().int().nullable(),
  photoUrl: z.string().nullable(),
  medicalNotes: z.string().nullable(),
  emergencyName: z.string().nullable(),
  emergencyPhone: z.string().nullable(),
  emergencyRelation: z.string().nullable(),
  /** False when the parent has not agreed to share medical notes. */
  medicalShared: z.boolean(),
  /** False when the parent has not agreed to ratings and reports. */
  mayAssess: z.boolean(),
  /** For opening a private conversation with the family. */
  parentId: id,
  parentName: z.string(),
  parentPhone: z.string(),
  batches: z.array(named.extend({ status: z.string() })),
  attendances: z.array(attendanceRowSchema),
  reports: z.array(reportSchema.extend({ coachName: z.string() })),
});

export const staffDemoSchema = z.object({
  id,
  status: z.string(),
  scheduledAt: isoDate,
  club: named,
  centreName: z.string().nullable(),
  intendedBatchName: z.string().nullable(),
  player: z.object({
    id,
    fullName: z.string(),
    dateOfBirth: isoDate,
    positions: z.array(z.string()),
    medicalNotes: z.string().nullable(),
  }),
  parentName: z.string(),
  parentPhone: z.string(),
  feePaise: paise,
  feePaid: z.boolean(),
  feedback: z.string().nullable(),
  feedbackRecorded: z.boolean(),
  recommendedBatchId: id.nullable(),
  recommendedPackageId: id.nullable(),
});

export const demoFeedbackSavedSchema = z.object({
  id,
  status: z.string(),
  feedbackRecordedAt: isoDate,
});

// ---------------------------------------------------------------------------
// Demos & chat
// ---------------------------------------------------------------------------

export const demoSlotsResponseSchema = z.object({
  demoEnabled: z.boolean(),
  feePaise: paise.optional(),
  requiredBeforeEnrollment: z.boolean().optional(),
  slots: z.array(
    z.object({
      id,
      startsAt: isoDate,
      endsAt: isoDate,
      placesLeft: z.number().int(),
      centre: named.extend({ address: z.string(), city: z.string() }),
    }),
  ),
});

export const demoBookedSchema = z.object({
  id,
  status: z.string(),
  scheduledAt: isoDate,
  feePaise: paise,
});

export const chatThreadSchema = z.object({
  id,
  type: z.enum(['BATCH_GROUP', 'DIRECT']),
  title: z.string(),
  club: named.extend({ logoUrl: z.string().nullable() }),
  batch: named.nullable(),
  myRole: z.string(),
  muted: z.boolean(),
  unreadCount: z.number().int(),
  lastMessage: z
    .object({ id, body: z.string(), createdAt: isoDate, senderAccount: named })
    .nullable(),
});

export const chatMessageSchema = z.object({
  id,
  body: z.string(),
  attachmentUrl: z.string().nullable(),
  createdAt: isoDate,
  senderAccount: named,
});

// ---------------------------------------------------------------------------
// Endpoints the mobile app calls
// ---------------------------------------------------------------------------

/** Keyed `METHOD /path`. `null` means the endpoint answers 204 with no body. */
export const endpoints = {
  'POST /api/v1/auth/signup': signupResponseSchema,
  'POST /api/v1/auth/verify': authSessionSchema,
  'POST /api/v1/auth/login': loginResponseSchema,
  'POST /api/v1/auth/resend': otpChallengeSchema,
  'POST /api/v1/auth/refresh': authTokensSchema,
  'DELETE /api/v1/auth/refresh': null,
  'GET /api/v1/accounts/me': accountSummarySchema,
  'PATCH /api/v1/accounts/me': accountSummarySchema,
  'DELETE /api/v1/accounts/me': null,
  'POST /api/v1/auth/password': null,
  'POST /api/v1/files': uploadedFileSchema,
  'GET /api/v1/notifications': z.array(notificationSchema),
  'PATCH /api/v1/notifications': null,
  'GET /api/v1/players/:playerId': playerDetailSchema,
  'PATCH /api/v1/players/:playerId': playerDetailSchema,
  'DELETE /api/v1/players/:playerId': null,
  'GET /api/v1/players/:playerId/progress': playerProgressSchema,
  'POST /api/v1/players/:playerId/consent/id-check': idCheckSchema,
  'DELETE /api/v1/players/:playerId/consent': z.object({
    withdrawnEntirely: z.boolean(),
    cancelledMembershipIds: z.array(id),
    message: z.string(),
  }),
  'GET /api/v1/players': z.array(playerProfileSchema),
  'POST /api/v1/players': playerCreatedSchema,
  'GET /api/v1/players/:playerId/consent': consentScreenDataSchema,
  'POST /api/v1/players/:playerId/consent': consentGrantedSchema,
  'POST /api/v1/players/:playerId/consent/verify': verificationStartSchema,
  'PUT /api/v1/players/:playerId/consent/verify': verificationCompleteSchema,
  'GET /api/v1/catalog': z.array(catalogCardSchema),
  'GET /api/v1/clubs': z.array(myClubSchema),
  'GET /api/v1/clubs/:clubId': clubDetailSchema,
  'GET /api/v1/clubs/:clubId/reviews': clubReviewsSchema,
  'PUT /api/v1/clubs/:clubId/reviews': reviewSavedSchema,
  'PATCH /api/v1/demos/:demoId': null,
  'DELETE /api/v1/demos/:demoId': null,
  'GET /api/v1/demos': demoSlotsResponseSchema,
  'POST /api/v1/demos': demoBookedSchema,
  'GET /api/v1/enrollment': enrollmentDecisionSchema,
  'POST /api/v1/enrollment': enrollmentCreatedSchema,
  'POST /api/v1/enrollment/waitlist': waitlistJoinedSchema,
  'DELETE /api/v1/enrollment/waitlist': null,
  'GET /api/v1/enrollment/trial': z.array(trialSessionSchema),
  'POST /api/v1/enrollment/trial': trialBookedSchema,
  'POST /api/v1/enrollment/placement': null,
  'GET /api/v1/memberships': membershipsResponseSchema,
  'POST /api/v1/memberships/:membershipId/cancel': cancelResultSchema,
  'POST /api/v1/memberships/:membershipId/pause': pauseResultSchema,
  'DELETE /api/v1/memberships/:membershipId/pause': z.object({ status: membershipStatusSchema }),
  'GET /api/v1/memberships/:membershipId/package': z.array(packageChoiceSchema),
  'POST /api/v1/memberships/:membershipId/package': packageChangedSchema,
  'POST /api/v1/memberships/:membershipId/charges': creditsChargeSchema,
  'DELETE /api/v1/memberships/:membershipId/charges': null,
  'GET /api/v1/schedule': z.array(scheduleEntrySchema),
  'POST /api/v1/sessions/:sessionId/booking': seatBookedSchema,
  'DELETE /api/v1/sessions/:sessionId/booking': seatReleasedSchema,
  'GET /api/v1/payments': paymentsResponseSchema,
  'POST /api/v1/payments': paymentStartedSchema,
  'GET /api/v1/payments/options': paymentOptionsSchema,
  'GET /api/v1/venues': z.array(venueCardSchema),
  'GET /api/v1/venues/:venueId': venueDetailSchema,
  'PUT /api/v1/venues/:venueId/reviews': reviewSavedSchema,
  'GET /api/v1/bookings': z.array(bookingSchema),
  'POST /api/v1/bookings': bookingHeldSchema,
  'DELETE /api/v1/bookings/:bookingId': bookingCancelledSchema,
  'GET /api/v1/sessions': z.array(coachSessionSchema),
  'PATCH /api/v1/sessions/:sessionId': null,
  'DELETE /api/v1/sessions/:sessionId': null,
  'GET /api/v1/coach/batches': z.array(coachBatchSchema),
  'GET /api/v1/coach/demos': z.array(staffDemoSchema),
  'POST /api/v1/demos/:demoId/feedback': demoFeedbackSavedSchema,
  'GET /api/v1/clubs/:clubId/players/:playerId': staffPlayerSchema,
  'POST /api/v1/players/:playerId/assessments': reportSchema,
  'POST /api/v1/assessments/:assessmentId/publish': null,
  'GET /api/v1/clubs/:clubId/id-check': idCheckPeopleSchema,
  'POST /api/v1/clubs/:clubId/id-check': idCheckPeopleSchema,
  'GET /api/v1/sessions/today': z.array(coachSessionSchema),
  'POST /api/v1/sessions/:sessionId/attendance': attendanceSyncResultSchema,
  'POST /api/v1/coach/check-in': checkInResultSchema,
  'GET /api/v1/chat/threads': z.array(chatThreadSchema),
  'GET /api/v1/chat/threads/:threadId/messages': z.array(chatMessageSchema),
  'POST /api/v1/chat/threads/:threadId/messages': chatMessageSchema,
  'POST /api/v1/chat/threads': z.object({ threadId: id }),
  'PATCH /api/v1/chat/threads/:threadId': null,
  'DELETE /api/v1/chat/messages/:messageId': null,
} as const;

export type EndpointKey = keyof typeof endpoints;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;
export type AuthAccount = z.infer<typeof authAccountSchema>;
export type AuthTokens = z.infer<typeof authTokensSchema>;
export type AuthSession = z.infer<typeof authSessionSchema>;
export type AccountSummary = z.infer<typeof accountSummarySchema>;
export type OtpChallenge = z.infer<typeof otpChallengeSchema>;
export type SignupResponse = z.infer<typeof signupResponseSchema>;
export type LoginNeedsVerification = z.infer<typeof loginNeedsVerificationSchema>;
export type PlayerConsentSummary = z.infer<typeof playerConsentSummarySchema>;
export type PlayerProfile = z.infer<typeof playerProfileSchema>;
export type PlayerCreated = z.infer<typeof playerCreatedSchema>;
export type ConsentPurpose = z.infer<typeof consentPurposeSchema>;
export type ConsentScreenData = z.infer<typeof consentScreenDataSchema>;
export type VerificationStart = z.infer<typeof verificationStartSchema>;
export type VerificationComplete = z.infer<typeof verificationCompleteSchema>;
export type CatalogCard = z.infer<typeof catalogCardSchema>;
export type MemberFacingConfig = z.infer<typeof memberFacingConfigSchema>;
export type PackageAddOn = z.infer<typeof packageAddOnSchema>;
export type ClubPackage = z.infer<typeof clubPackageSchema>;
export type ClubBatch = z.infer<typeof clubBatchSchema>;
export type ClubDetail = z.infer<typeof clubDetailSchema>;
export type MyClub = z.infer<typeof myClubSchema>;
export type EnrollmentStep = z.infer<typeof enrollmentStepSchema>;
export type EnrollmentAction = z.infer<typeof enrollmentActionSchema>;
export type EnrollmentDecision = z.infer<typeof enrollmentDecisionSchema>;
export type EnrollmentCreated = z.infer<typeof enrollmentCreatedSchema>;
export type WaitlistJoined = z.infer<typeof waitlistJoinedSchema>;
export type MembershipPolicies = z.infer<typeof membershipPoliciesSchema>;
export type Membership = z.infer<typeof membershipSchema>;
export type MembershipsResponse = z.infer<typeof membershipsResponseSchema>;
export type AttendanceMark = z.infer<typeof attendanceMarkSchema>;
export type RosterEntry = z.infer<typeof rosterEntrySchema>;
export type CoachSession = z.infer<typeof coachSessionSchema>;
export type CheckInResult = z.infer<typeof checkInResultSchema>;
export type AttendanceSyncResult = z.infer<typeof attendanceSyncResultSchema>;
export type DemoSlotsResponse = z.infer<typeof demoSlotsResponseSchema>;
export type ChatThread = z.infer<typeof chatThreadSchema>;
export type ChatMessage = z.infer<typeof chatMessageSchema>;
export type PlayerDetail = z.infer<typeof playerDetailSchema>;
export type PlayerProgress = z.infer<typeof playerProgressSchema>;
export type IdCheck = z.infer<typeof idCheckSchema>;
export type ClubReviews = z.infer<typeof clubReviewsSchema>;
export type PackageChoice = z.infer<typeof packageChoiceSchema>;
export type ScheduleEntry = z.infer<typeof scheduleEntrySchema>;
export type PayMethod = z.infer<typeof payMethodSchema>;
export type PaymentOptions = z.infer<typeof paymentOptionsSchema>;
export type PaymentStarted = z.infer<typeof paymentStartedSchema>;
export type PaymentsResponse = z.infer<typeof paymentsResponseSchema>;
export type VenueCard = z.infer<typeof venueCardSchema>;
export type VenueDetail = z.infer<typeof venueDetailSchema>;
export type Booking = z.infer<typeof bookingSchema>;
export type AppNotification = z.infer<typeof notificationSchema>;
export type CoachBatch = z.infer<typeof coachBatchSchema>;
export type StaffPlayer = z.infer<typeof staffPlayerSchema>;
export type StaffDemo = z.infer<typeof staffDemoSchema>;
export type TrialSession = z.infer<typeof trialSessionSchema>;
