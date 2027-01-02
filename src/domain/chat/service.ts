/**
 * Who is in which conversation, and the rules for posting.
 */

import { z } from 'zod';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { istMinuteOfDay } from '@/lib/ist';
import { assertThreadParticipant, clubAccessOf } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import { parseClubConfig, parseClubConfigSafe } from '../config/engine';
import { playersConsentingTo } from '../consent/service';

const senderSelect = { senderAccount: { select: { id: true, name: true } } } as const;

/**
 * Makes a batch's group chat hold exactly the people who belong in it: the
 * owner, the coach, and the families of members who agreed to be in the chat.
 * Call it after anything that changes one of those.
 */
export async function syncBatchThread(batchId: string): Promise<void> {
  const batch = await prisma.batch.findUnique({
    where: { id: batchId },
    select: {
      name: true,
      clubId: true,
      isActive: true,
      club: { select: { ownerAccountId: true } },
      coach: { select: { accountId: true, isActive: true } },
      memberships: {
        where: { status: { in: ['ACTIVE', 'PAUSED'] } },
        select: { playerProfileId: true, playerProfile: { select: { accountId: true } } },
      },
    },
  });
  if (!batch) return;

  const agreed = await playersConsentingTo(
    'BATCH_CHAT',
    batch.memberships.map((membership) => membership.playerProfileId),
  );
  const wanted = new Map<string, string>();
  for (const { playerProfileId, playerProfile } of batch.memberships) {
    if (agreed.has(playerProfileId)) wanted.set(playerProfile.accountId, 'member');
  }
  if (batch.coach?.isActive && batch.coach.accountId) wanted.set(batch.coach.accountId, 'coach');
  wanted.set(batch.club.ownerAccountId, 'owner');

  const thread = await prisma.chatThread.upsert({
    where: { batchId },
    create: { batchId, clubId: batch.clubId, title: batch.name },
    update: { title: batch.name, isActive: batch.isActive },
    select: { id: true },
  });
  await prisma.$transaction([
    prisma.chatParticipant.deleteMany({
      where: { threadId: thread.id, accountId: { notIn: [...wanted.keys()] } },
    }),
    prisma.chatParticipant.createMany({
      data: [...wanted].map(([accountId, role]) => ({ threadId: thread.id, accountId, role })),
      skipDuplicates: true,
    }),
  ]);
}

/** Every thread of a player's batches, for when a family changes its consent. */
export async function syncPlayerThreads(playerProfileId: string): Promise<void> {
  const memberships = await prisma.membership.findMany({
    where: { playerProfileId },
    distinct: ['batchId'],
    select: { batchId: true },
  });
  for (const { batchId } of memberships) await syncBatchThread(batchId);
}

/** The caller's conversations at clubs that have chat switched on. */
export async function myThreads(actor: Actor, clubId?: string) {
  const participations = await prisma.chatParticipant.findMany({
    where: { accountId: actor.accountId, thread: { isActive: true, clubId } },
    include: {
      thread: {
        include: {
          club: { select: { id: true, name: true, logoUrl: true, config: true } },
          batch: { select: { id: true, name: true } },
          participants: { select: { accountId: true, role: true, account: { select: { name: true } } } },
          messages: {
            where: { deletedAt: null },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { id: true, body: true, createdAt: true, ...senderSelect },
          },
        },
      },
    },
  });

  const threads = await Promise.all(
    participations
      .filter(({ thread, role }) => {
        if (role !== 'member' && clubAccessOf(actor, thread.clubId) === 'NONE') return false;
        const { communication } = parseClubConfigSafe(thread.club.config).config;
        return thread.type === 'BATCH_GROUP'
          ? communication.batchChatEnabled
          : communication.directChatEnabled;
      })
      .map(async ({ thread, role, lastReadAt, mutedAt }) => ({
        id: thread.id,
        type: thread.type,
        title:
          thread.type === 'BATCH_GROUP'
            ? thread.title
            : role === 'member'
              ? thread.club.name
              : (thread.participants.find((person) => person.role === 'member')?.account.name ??
                thread.title),
        club: { id: thread.club.id, name: thread.club.name, logoUrl: thread.club.logoUrl },
        batch: thread.batch,
        myRole: role,
        muted: mutedAt !== null,
        unreadCount: await prisma.chatMessage.count({
          where: {
            threadId: thread.id,
            deletedAt: null,
            senderAccountId: { not: actor.accountId },
            ...(lastReadAt ? { createdAt: { gt: lastReadAt } } : {}),
          },
        }),
        lastMessage: thread.messages[0] ?? null,
      })),
  );
  const at = (thread: (typeof threads)[number]) => thread.lastMessage?.createdAt.getTime() ?? 0;
  return threads.sort((a, b) => at(b) - at(a));
}

export async function readThread(actor: Actor, threadId: string, page = 1, perPage = 100) {
  await assertThreadParticipant(actor, threadId);
  const messages = await prisma.chatMessage.findMany({
    where: { threadId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    skip: (page - 1) * perPage,
    take: perPage,
    include: senderSelect,
  });
  await prisma.chatParticipant.update({
    where: { threadId_accountId: { threadId, accountId: actor.accountId } },
    data: { lastReadAt: new Date() },
  });
  return messages.reverse();
}

export const messageSchema = z.object({
  body: z.string().trim().min(1, 'Write a message first.').max(4000),
  /** Lets the client retry a send without posting twice. */
  clientMutationId: z.string().min(8).max(64).optional(),
});

/** Staff may post at any hour: a late change is when they most need to. */
export async function postMessage(
  actor: Actor,
  threadId: string,
  input: z.infer<typeof messageSchema>,
) {
  await assertThreadParticipant(actor, threadId);
  const thread = await prisma.chatThread.findUniqueOrThrow({
    where: { id: threadId },
    select: { isActive: true, type: true, club: { select: { id: true, config: true } } },
  });
  if (!thread.isActive) throw ApiError.conflict('This conversation is closed.');

  const { communication } = parseClubConfig(thread.club.config);
  const open =
    thread.type === 'BATCH_GROUP' ? communication.batchChatEnabled : communication.directChatEnabled;
  if (!open) throw ApiError.forbidden('This club has switched this chat off.');

  if (clubAccessOf(actor, thread.club.id) === 'NONE') {
    const minute = istMinuteOfDay();
    const { startMinute, endMinute } = communication.memberPostingHours;
    if (minute < startMinute || minute > endMinute) {
      throw ApiError.forbidden('This club limits when members can post in the chat.');
    }
  }

  if (input.clientMutationId) {
    const earlier = await prisma.chatMessage.findUnique({
      where: { clientMutationId: input.clientMutationId },
      include: senderSelect,
    });
    if (earlier) {
      // The id comes from the client, so it may belong to someone else's message.
      if (earlier.senderAccountId !== actor.accountId || earlier.threadId !== threadId) {
        throw ApiError.conflict('That message id is already in use. Send a new one.');
      }
      return earlier;
    }
  }
  return prisma.chatMessage.create({
    data: { threadId, senderAccountId: actor.accountId, ...input },
    include: senderSelect,
  });
}

/** Staff remove a message from the group; senders can take back their own. */
export async function removeMessage(actor: Actor, messageId: string): Promise<void> {
  const message = await prisma.chatMessage.findUnique({
    where: { id: messageId },
    select: { senderAccountId: true, threadId: true, thread: { select: { clubId: true } } },
  });
  if (!message) throw ApiError.notFound('Message');
  await assertThreadParticipant(actor, message.threadId);
  const own = message.senderAccountId === actor.accountId;
  if (!own && clubAccessOf(actor, message.thread.clubId) === 'NONE') {
    throw ApiError.forbidden('You can only remove your own messages.');
  }
  await prisma.chatMessage.update({ where: { id: messageId }, data: { deletedAt: new Date() } });
}

export async function muteThread(actor: Actor, threadId: string, muted: boolean): Promise<void> {
  await assertThreadParticipant(actor, threadId);
  await prisma.chatParticipant.update({
    where: { threadId_accountId: { threadId, accountId: actor.accountId } },
    data: { mutedAt: muted ? new Date() : null },
  });
}

export const directThreadSchema = z.object({
  clubId: z.string().min(1),
  /** For staff: the family to write to. Families leave it out. */
  accountId: z.string().min(1).optional(),
});

/**
 * Opens the private conversation between a family and the club, with the owner
 * and the player's coaches in it, or returns the one that is already there.
 */
export async function openDirectThread(
  actor: Actor,
  { clubId, accountId }: z.infer<typeof directThreadSchema>,
): Promise<{ threadId: string }> {
  const familyId = accountId ?? actor.accountId;
  const club = await prisma.club.findUnique({
    where: { id: clubId },
    select: { name: true, ownerAccountId: true, config: true },
  });
  if (!club) throw ApiError.notFound('Club');
  const access = clubAccessOf(actor, clubId);
  if (familyId !== actor.accountId && access === 'NONE') {
    throw ApiError.forbidden('You are not part of this club.');
  }

  const memberships = await prisma.membership.findMany({
    where: {
      playerProfile: { accountId: familyId },
      batch: {
        clubId,
        // A coach may write to the families of their own batches.
        ...(access === 'COACH' && familyId !== actor.accountId
          ? { coachId: { in: actor.coachIds } }
          : {}),
      },
      status: { in: ['ACTIVE', 'PAUSED', 'PENDING_PAYMENT', 'PENDING_APPROVAL'] },
    },
    select: { batch: { select: { coach: { select: { accountId: true, isActive: true } } } } },
  });
  if (memberships.length === 0) {
    throw ApiError.forbidden('Private messages are for members of the club.');
  }
  if (!parseClubConfig(club.config).communication.directChatEnabled) {
    throw ApiError.forbidden('This club has switched private messages off.');
  }

  const existing = await prisma.chatThread.findFirst({
    where: {
      clubId,
      type: 'DIRECT',
      participants: { some: { accountId: familyId, role: 'member' } },
    },
    select: { id: true },
  });
  const thread =
    existing ??
    (await prisma.chatThread.create({
      data: {
        clubId,
        type: 'DIRECT',
        title: club.name,
        participants: { create: { accountId: familyId, role: 'member' } },
      },
      select: { id: true },
    }));

  const staff = new Map<string, string>([[club.ownerAccountId, 'owner']]);
  for (const { batch } of memberships) {
    if (batch.coach?.isActive && batch.coach.accountId) staff.set(batch.coach.accountId, 'coach');
  }
  staff.delete(familyId);
  await prisma.chatParticipant.createMany({
    data: [...staff].map(([id, role]) => ({ threadId: thread.id, accountId: id, role })),
    skipDuplicates: true,
  });
  return { threadId: thread.id };
}
