import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { POST as sync } from '@/app/api/v1/sessions/[sessionId]/attendance/route';
import { call, createAccount, createClub, createPlayer, resetDatabase } from './fixtures';

/** Makes PostgreSQL itself refuse attendance rows for one player. */
async function breakWritesFor(playerProfileId: string) {
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION test_break_attendance() RETURNS trigger AS $$
    BEGIN
      IF NEW."playerProfileId" = '${playerProfileId}' THEN RAISE EXCEPTION 'disk full'; END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER test_break_attendance BEFORE INSERT ON "attendances"
    FOR EACH ROW EXECUTE FUNCTION test_break_attendance()`);
}

const repairWrites = () =>
  prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS test_break_attendance() CASCADE');

interface SyncResult {
  applied: number;
  rejected: Array<{ clientMutationId: string }>;
  acknowledgedMutationIds: string[];
}

describe('attendance sync', () => {
  beforeEach(resetDatabase);
  afterEach(repairWrites);

  it('confirms only the marks it saved or can never save', async () => {
    const { batch, pkg, centre, coach, coachAccount } = await createClub();
    const session = await prisma.session.create({
      data: {
        batchId: batch.id,
        centreId: centre.id,
        coachId: coach.id,
        startsAt: new Date(),
        endsAt: new Date(Date.now() + 3_600_000),
      },
    });
    const [saved, unlucky, outsider] = await Promise.all(
      [1, 2, 3].map(async () => createPlayer((await createAccount()).id)),
    );
    for (const player of [saved!, unlucky!]) {
      await prisma.membership.create({
        data: {
          playerProfileId: player.id,
          batchId: batch.id,
          packageId: pkg.id,
          status: 'ACTIVE',
          totalPaise: 0,
        },
      });
    }

    const send = async () => {
      const response = await call(sync, {
        method: 'POST',
        token: coachAccount.token,
        params: { sessionId: session.id },
        body: {
          entries: [
            [saved!, 'mark-saved'],
            [unlucky!, 'mark-unlucky'],
            [outsider!, 'mark-outsider'],
          ].map(([player, clientMutationId]) => ({
            playerProfileId: (player as { id: string }).id,
            status: 'PRESENT',
            recordedAtDevice: new Date().toISOString(),
            clientMutationId,
          })),
        },
      });
      expect(response.status).toBe(200);
      return response.data as SyncResult;
    };

    await breakWritesFor(unlucky!.id);
    const first = await send();
    expect(first.acknowledgedMutationIds.sort()).toEqual(['mark-outsider', 'mark-saved']);
    expect(first.rejected.map((item) => item.clientMutationId)).toEqual(['mark-outsider']);

    await repairWrites();
    const second = await send();
    expect(second.acknowledgedMutationIds).toContain('mark-unlucky');
    expect(await prisma.attendance.count()).toBe(2);
  });
});
