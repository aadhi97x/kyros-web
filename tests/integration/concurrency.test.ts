import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { POST as enroll } from '@/app/api/v1/enrollment/route';
import { POST as bookDemo } from '@/app/api/v1/demos/route';
import { call, createAccount, createClub, createPlayer, resetDatabase } from './fixtures';

const RIVALS = 8;

async function createRivals() {
  return Promise.all(
    Array.from({ length: RIVALS }, async () => {
      const account = await createAccount({ type: 'ADULT_PLAYER' });
      return { account, player: await createPlayer(account.id) };
    }),
  );
}

describe('places under concurrent requests', () => {
  beforeEach(resetDatabase);

  it('gives the last place in a batch to exactly one player', async () => {
    const { club, batch, pkg } = await createClub({ capacity: 1 });
    const rivals = await createRivals();

    const responses = await Promise.all(
      rivals.map(({ account, player }) =>
        call(enroll, {
          method: 'POST',
          token: account.token,
          body: {
            playerProfileId: player.id,
            clubId: club.id,
            batchId: batch.id,
            packageId: pkg.id,
          },
        }),
      ),
    );

    expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
    for (const loser of responses.filter((response) => response.status !== 201)) {
      expect(loser.status).toBe(409);
    }
    expect(await prisma.membership.count()).toBe(1);
    expect((await prisma.batch.findUniqueOrThrow({ where: { id: batch.id } })).activeCount).toBe(1);
  });

  it('gives the last place in a demo slot to exactly one player', async () => {
    const { club, centre } = await createClub({ config: { demo: { enabled: true } } });
    const startsAt = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    const slot = await prisma.demoSlot.create({
      data: {
        clubId: club.id,
        centreId: centre.id,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 60 * 60 * 1000),
        capacity: 1,
      },
    });
    const rivals = await createRivals();

    const responses = await Promise.all(
      rivals.map(({ account, player }) =>
        call(bookDemo, {
          method: 'POST',
          token: account.token,
          body: { clubId: club.id, playerProfileId: player.id, demoSlotId: slot.id },
        }),
      ),
    );

    expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
    expect(responses.filter((response) => response.status === 409)).toHaveLength(RIVALS - 1);
    expect(await prisma.demoBooking.count()).toBe(1);
  });
});
