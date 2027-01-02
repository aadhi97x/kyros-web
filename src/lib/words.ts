/** How the stored values are said to people. */

export const MODES = { ACADEMY: 'Regular training', CREDITS: 'Pay per session' } as const;
export const BATCH_TYPES = { GENERAL: 'Open to all', SQUAD: 'Squad', ELITE: 'Elite' } as const;
export const LEVELS = {
  BEGINNER: 'Beginner',
  INTERMEDIATE: 'Intermediate',
  ADVANCED: 'Advanced',
  ELITE: 'Elite',
} as const;
export const BILLING = {
  MONTHLY: 'a month',
  TERM: 'a term',
  CREDIT_PACK: 'a pack',
  PER_SESSION: 'a session',
} as const;
export const MEMBERSHIP = {
  PENDING_APPROVAL: 'Waiting for approval',
  PENDING_PAYMENT: 'Waiting for payment',
  ACTIVE: 'Active',
  PAUSED: 'Paused',
  CANCELLED: 'Ended',
  EXPIRED: 'Ended',
} as const;
export const METHODS = {
  UPI: 'UPI',
  CARD: 'Card',
  NETBANKING: 'Netbanking',
  CASH: 'Cash',
  BANK_TRANSFER: 'Bank transfer',
  WALLET: 'Wallet',
} as const;
export const PAYMENT_TYPES = {
  MEMBERSHIP_FEE: 'Membership fee',
  INSTALMENT: 'Instalment',
  RENEWAL: 'Renewal',
  UPGRADE: 'Package change',
  CREDIT_PACK: 'More sessions',
  TURF_BOOKING: 'Turf',
  DEMO_FEE: 'Demo session',
  WALLET_TOPUP: 'Wallet',
  REFUND: 'Refund',
  ADD_ON: 'Extra',
} as const;
export const MARKS = { PRESENT: 'Present', LATE: 'Late', ABSENT: 'Absent', EXCUSED: 'Excused' } as const;
export const PERIODS = {
  SESSION: 'After a session',
  MONTHLY: 'Monthly report',
  QUARTERLY: 'Quarterly report',
  ANNUAL: 'Yearly report',
} as const;
export const SURFACE_NAMES = {
  ARTIFICIAL_TURF: 'Artificial turf',
  NATURAL_GRASS: 'Natural grass',
  HYBRID: 'Hybrid grass',
  INDOOR_COURT: 'Indoor court',
  CONCRETE: 'Concrete',
} as const;
export const PAUSE_REASONS = { INJURY: 'Injury', ILLNESS: 'Illness', TRAVEL: 'Travel', OTHER: 'Other' } as const;

/** Looks a stored value up, and shows something readable even for a new one. */
export const say = (words: Record<string, string>, value: string | null | undefined): string =>
  value ? (words[value] ?? value.toLowerCase().replaceAll('_', ' ')) : '';

export const choices = (words: Record<string, string>) =>
  Object.entries(words).map(([value, label]) => ({ value, label }));

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
