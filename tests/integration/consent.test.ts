import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { resetEnvCache } from '@/lib/env';
import { POST as grant } from '@/app/api/v1/players/[playerId]/consent/route';
import { POST as start, PUT as complete } from '@/app/api/v1/players/[playerId]/consent/verify/route';
import { GET as today } from '@/app/api/v1/sessions/today/route';
import { call, createAccount, createClub, createPlayer, resetDatabase } from './fixtures';

const REQUIRED = ['ENROLLMENT_ADMIN', 'ATTENDANCE_RECORDS'];

async function createFamily() {
  const parent = await createAccount();
  const child = await createPlayer(parent.id, 10);
  const as = { token: parent.token, params: { playerId: child.id } };
  return { parent, child, as };
}

type Family = Awaited<ReturnType<typeof createFamily>>;

async function verifyParent({ as }: Family): Promise<string> {
  const started = await call(start, { method: 'POST', ...as, body: {} });
  const { requestId } = started.data as { requestId: string };
  await call(complete, { method: 'PUT', ...as, body: { requestId, payload: { confirm: true } } });
  return requestId;
}

function pendingRequest({ parent, child }: Family, method: 'MOCK' | 'MANUAL_OFFLINE') {
  return prisma.consentVerificationRequest.create({
    data: {
      accountId: parent.id,
      playerProfileId: child.id,
      method,
      stateToken: `state-${method}`,
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
}

describe('parent verification', () => {
  beforeEach(resetDatabase);

  describe('on a deployment that uses DigiLocker', () => {
    const live = {
      CONSENT_VERIFIER: 'digilocker',
      DIGILOCKER_CLIENT_ID: 'client',
      DIGILOCKER_REDIRECT_URI: 'https://kyros.test/callback',
    };
    const before = Object.fromEntries(Object.keys(live).map((key) => [key, process.env[key]]));

    beforeEach(() => {
      Object.assign(process.env, live);
      resetEnvCache();
    });
    afterEach(() => {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      resetEnvCache();
    });

    it.each(['MOCK', 'MANUAL_OFFLINE'])('ignores a parent who asks for %s', async (method) => {
      const { as } = await createFamily();
      const response = await call(start, { method: 'POST', ...as, body: { method } });
      expect(response.data).toMatchObject({ method: 'DIGILOCKER', isRedirectFlow: true });
    });

    it('does not complete a mock verification', async () => {
      const family = await createFamily();
      const { id } = await pendingRequest(family, 'MOCK');
      const response = await call(complete, {
        method: 'PUT',
        ...family.as,
        body: { requestId: id, payload: { confirm: true } },
      });
      expect(response.status).toBe(403);
    });
  });

  it('does not let a parent complete the check that staff must make', async () => {
    const family = await createFamily();
    const { id } = await pendingRequest(family, 'MANUAL_OFFLINE');
    const response = await call(complete, {
      method: 'PUT',
      ...family.as,
      body: {
        requestId: id,
        payload: { verifiedByAccountId: family.parent.id, documentType: 'passport' },
      },
    });
    expect(response.status).toBe(403);
  });

  it('accepts one verification for one consent record only', async () => {
    const family = await createFamily();
    const verificationRequestId = await verifyParent(family);
    const submit = () =>
      call(grant, {
        method: 'POST',
        ...family.as,
        body: { scopes: REQUIRED, verificationRequestId },
      });

    const responses = await Promise.all([submit(), submit(), submit()]);
    responses.push(await submit());

    expect(responses.filter(({ status }) => status === 201)).toHaveLength(1);
    expect(responses.filter(({ status }) => status === 409)).toHaveLength(3);
    expect(await prisma.consentRecord.count()).toBe(1);
  });

  it('keeps the verification usable when the consent itself was refused', async () => {
    const family = await createFamily();
    const verificationRequestId = await verifyParent(family);
    const submit = (scopes: string[]) =>
      call(grant, { method: 'POST', ...family.as, body: { scopes, verificationRequestId } });

    expect((await submit(['BATCH_CHAT'])).status).toBe(422);
    expect((await submit(REQUIRED)).status).toBe(201);
  });
});

describe('medical notes on the coach roster', () => {
  beforeEach(resetDatabase);

  it('shows them only for adults and for children with medical consent', async () => {
    const { batch, pkg, centre, coach, coachAccount } = await createClub();
    const startsAt = new Date();
    await prisma.session.create({
      data: {
        batchId: batch.id,
        centreId: centre.id,
        coachId: coach.id,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 3_600_000),
      },
    });

    const add = async (ageYears: number, scopes?: string[]) => {
      const account = await createAccount();
      const player = await createPlayer(account.id, ageYears);
      await prisma.playerProfile.update({
        where: { id: player.id },
        data: { medicalNotes: 'Asthma' },
      });
      await prisma.membership.create({
        data: {
          playerProfileId: player.id,
          batchId: batch.id,
          packageId: pkg.id,
          status: 'ACTIVE',
          totalPaise: 0,
        },
      });
      if (scopes) {
        await prisma.consentRecord.create({
          data: {
            playerProfileId: player.id,
            consentingAccountId: account.id,
            scopes,
            noticeVersion: 'test',
            noticeText: 'test',
            verificationMethod: 'MOCK',
            verifiedAt: new Date(),
          },
        });
      }
      return player.id;
    };

    const adult = await add(25);
    const allowed = await add(10, [...REQUIRED, 'MEDICAL_EMERGENCY']);
    const declined = await add(10, REQUIRED);
    const noConsent = await add(10);

    const response = await call(today, { token: coachAccount.token });
    const [session] = response.data as Array<{
      roster: Array<{ playerProfileId: string; medicalNotes: string | null }>;
    }>;
    const notes = Object.fromEntries(
      session!.roster.map((entry) => [entry.playerProfileId, entry.medicalNotes]),
    );

    expect(notes).toEqual({
      [adult]: 'Asthma',
      [allowed]: 'Asthma',
      [declined]: null,
      [noConsent]: null,
    });
  });
});
