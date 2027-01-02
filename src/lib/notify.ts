import type { NotificationType, Prisma } from '@prisma/client';
import { prisma } from './db';

export interface Notice {
  accountId: string;
  /** The player it is about, when there is one. */
  playerProfileId?: string | null;
  type: NotificationType;
  title: string;
  body: string;
  /** Ids the app uses to open the right screen. */
  data?: Record<string, string>;
}

/** What a person can switch off, and the notices each switch covers. */
const SWITCHES: Partial<Record<NotificationType, string>> = {
  SESSION_REMINDER: 'sessions',
  PAYMENT_REMINDER: 'payments',
  INSTALMENT_DUE: 'payments',
  ABSENTEE_FOLLOWUP: 'attendance',
  REPORT_PUBLISHED: 'reports',
};

/** Puts notices in people's inboxes, leaving out what they switched off. */
export async function notify(
  notices: Notice | Notice[],
  tx: Prisma.TransactionClient = prisma,
): Promise<void> {
  const list = Array.isArray(notices) ? notices : [notices];
  if (list.length === 0) return;

  const accounts = await tx.account.findMany({
    where: { id: { in: [...new Set(list.map(({ accountId }) => accountId))] } },
    select: { id: true, notificationPrefs: true },
  });
  const prefs = new Map(
    accounts.map(({ id, notificationPrefs }) => [id, notificationPrefs as Record<string, boolean> | null]),
  );
  const wanted = list.filter(({ accountId, type }) => {
    const key = SWITCHES[type];
    return prefs.has(accountId) && !(key && prefs.get(accountId)?.[key] === false);
  });
  await tx.notification.createMany({ data: wanted.map((notice) => ({ ...notice, sentAt: new Date() })) });
}
