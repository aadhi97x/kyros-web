import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { resetEnvCache } from '@/lib/env';
import { loadActor } from '@/lib/auth/session';
import { createResetLink, eraseDueAccounts, useResetLink } from '@/domain/account/service';
import { acceptInvite, claimInvite, inviteCoach, inviteFamilies } from '@/domain/club/invites';
import { askForIdCheck, confirmIdCheck } from '@/domain/consent/in-person';
import { getConsentStatus } from '@/domain/consent/service';
import { playerForStaff } from '@/domain/club/people';
import { POST as login } from '@/app/api/v1/auth/login/route';
import { DELETE as leave } from '@/app/api/v1/accounts/me/route';
import { GET as picture } from '@/app/api/v1/files/[fileId]/route';
import { fileUrl, storeImage } from '@/lib/files';
import { call, createAccount, createClub, createPlayer, resetDatabase } from './fixtures';
import { hashPassword } from '@/lib/auth/password';

const PASSWORD = 'long-enough-Pass-1';
const tokenOf = (link: string) => link.split('/').pop()!;

describe('consent with the ID checked at the club', () => {
  beforeEach(async () => {
    process.env.CONSENT_VERIFIER = 'manual';
    resetEnvCache();
    await resetDatabase();
  });
  afterEach(() => {
    process.env.CONSENT_VERIFIER = 'mock';
    resetEnvCache();
  });
  const scopes = ['ENROLLMENT_ADMIN' as const, 'ATTENDANCE_RECORDS' as const];

  it('records exactly what the parent chose, once staff have seen the ID', async () => {
    const world = await createClub();
    const parent = await createAccount();
    const child = await createPlayer(parent.id, 10);
    const asked = await askForIdCheck(await loadActor(parent.id), child.id, {
      clubId: world.club.id,
      scopes,
    });
    expect((await getConsentStatus(child.id)).satisfied).toBe(false);

    const coach = await loadActor(world.coachAccount.id);
    const check = { clubId: world.club.id, code: asked.code, documentType: 'Passport' as const };
    await confirmIdCheck(coach, check);
    const status = await getConsentStatus(child.id);
    expect(status.satisfied).toBe(true);
    expect([...status.activeScopes].sort()).toEqual([...scopes].sort());
    const record = await prisma.consentRecord.findFirstOrThrow();
    expect(record.consentingAccountId).toBe(parent.id);
    // Nothing about the ID but its kind is kept, and the code is spent.
    await expect(confirmIdCheck(coach, check)).rejects.toThrow(/No parent/);
  });

  it('refuses other clubs, and a parent vouching for themself', async () => {
    const [world, other] = [await createClub(), await createClub()];
    // The coach is a parent at the same club.
    const coach = await loadActor(world.coachAccount.id);
    const child = await createPlayer(coach.accountId, 10);
    const { code } = await askForIdCheck(coach, child.id, { clubId: world.club.id, scopes });
    const check = { clubId: world.club.id, code, documentType: 'PAN' as const };
    await expect(confirmIdCheck(coach, check)).rejects.toThrow(/Somebody else/);
    const stranger = await loadActor(other.owner.id);
    await expect(confirmIdCheck(stranger, check)).rejects.toThrow(/not part/);
    await expect(
      confirmIdCheck(stranger, { ...check, clubId: other.club.id }),
    ).rejects.toThrow(/No parent/);
    expect((await getConsentStatus(child.id)).satisfied).toBe(false);
  });

  it('shows staff medical notes and the photo only with the parent’s agreement', async () => {
    const world = await createClub();
    const parent = await createAccount();
    const child = await createPlayer(parent.id, 10);
    await prisma.playerProfile.update({
      where: { id: child.id },
      data: { medicalNotes: 'Asthma', photoUrl: 'file:x' },
    });
    await prisma.membership.create({
      data: {
        playerProfileId: child.id,
        batchId: world.batch.id,
        packageId: world.pkg.id,
        status: 'ACTIVE',
        totalPaise: 0,
      },
    });
    const coach = await loadActor(world.coachAccount.id);
    const view = () => playerForStaff(coach, world.club.id, child.id);
    expect(await view()).toMatchObject({ medicalNotes: null, photoUrl: null, mayAssess: false });

    const { code } = await askForIdCheck(await loadActor(parent.id), child.id, {
      clubId: world.club.id,
      scopes: [...scopes, 'MEDICAL_EMERGENCY'],
    });
    await confirmIdCheck(coach, { clubId: world.club.id, code, documentType: 'PAN' });
    expect(await view()).toMatchObject({ medicalNotes: 'Asthma', photoUrl: null });
  });
});

describe('join links', () => {
  beforeEach(resetDatabase);

  it('open an account once, for the number they were made for', async () => {
    const world = await createClub();
    const { sent, problems } = await inviteFamilies(await loadActor(world.owner.id), world.club.id, {
      people: [
        { name: 'Asha', phone: '98123 45670' },
        { name: 'Wrong', phone: '123' },
      ],
    });
    expect(sent).toHaveLength(1);
    expect(problems).toHaveLength(1);
    const token = tokenOf(sent[0]!.link);
    const { accountId } = await acceptInvite(token, { name: 'Asha', password: PASSWORD });
    expect(await prisma.account.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({
      phone: '+919812345670',
      status: 'ACTIVE',
      role: 'MEMBER',
    });
    await expect(acceptInvite(token, { name: 'X Y', password: PASSWORD })).rejects.toThrow(/run out/);
  });

  it('never change the password of somebody who already has an account', async () => {
    const world = await createClub();
    const phone = '+919812345671';
    const existing = await createAccount({ passwordHash: 'kept' });
    await prisma.account.update({ where: { id: existing.id }, data: { phone } });
    const { sent } = await inviteFamilies(await loadActor(world.owner.id), world.club.id, {
      people: [{ name: 'Asha', phone }],
    });
    const token = tokenOf(sent[0]!.link);
    await expect(acceptInvite(token, { name: 'Thief', password: PASSWORD })).rejects.toThrow(/Sign in/);
    expect(
      (await prisma.account.findUniqueOrThrow({ where: { id: existing.id } })).passwordHash,
    ).toBe('kept');
    await expect(claimInvite((await createAccount()).id, token)).rejects.toThrow(/another phone/);
  });

  it('give a coach their own login at that club', async () => {
    const world = await createClub();
    const coach = await prisma.coach.create({
      data: { clubId: world.club.id, name: 'New Coach', phone: '9812345672' },
    });
    const { link } = await inviteCoach(await loadActor(world.owner.id), world.club.id, coach.id);
    const { accountId } = await acceptInvite(tokenOf(link), { name: 'New Coach', password: PASSWORD });
    const actor = await loadActor(accountId);
    expect(actor.coachIdByClub[world.club.id]).toBe(coach.id);
    expect(actor.ownedClubIds).toEqual([]);
  });
});

describe('the account itself', () => {
  beforeEach(resetDatabase);

  it('gets a new password through a link only Kyros can make', async () => {
    const person = await createAccount({ passwordHash: await hashPassword(PASSWORD) });
    const world = await createClub();
    await expect(createResetLink(await loadActor(world.owner.id), person.id)).rejects.toThrow();
    const admin = await createAccount({ role: 'PLATFORM_ADMIN' });
    const token = tokenOf(await createResetLink(await loadActor(admin.id), person.id));
    await useResetLink(token, 'another-long-Pass-2');
    await expect(useResetLink(token, 'third-long-Pass-3')).rejects.toThrow();

    const signIn = (password: string) =>
      call(login, { method: 'POST', body: { phone: person.phone, password } });
    expect((await signIn(PASSWORD)).status).toBe(401);
    expect((await signIn('another-long-Pass-2')).status).toBe(200);
  });

  it('is erased a week after the person asked', async () => {
    const world = await createClub();
    const person = await createAccount({ passwordHash: await hashPassword(PASSWORD) });
    const child = await createPlayer(person.id, 10);
    await prisma.membership.create({
      data: {
        playerProfileId: child.id,
        batchId: world.batch.id,
        packageId: world.pkg.id,
        status: 'ACTIVE',
        startDate: new Date(),
        totalPaise: 0,
      },
    });
    const ask = (password: string) =>
      call(leave, { method: 'DELETE', token: person.token, body: { password } });
    expect((await ask('wrong')).status).toBe(400);
    expect((await ask(PASSWORD)).status).toBe(204);
    expect((await ask(PASSWORD)).status).toBe(403);

    expect(await eraseDueAccounts()).toBe(0);
    expect(await eraseDueAccounts(new Date(Date.now() + 8 * 86_400_000))).toBe(1);
    const everything = JSON.stringify([
      await prisma.account.findUnique({ where: { id: person.id } }),
      await prisma.playerProfile.findUnique({ where: { id: child.id } }),
      await prisma.auditEvent.findMany(),
    ]);
    for (const secret of [person.name, person.phone, child.fullName]) {
      expect(everything).not.toContain(secret);
    }
  });

  it('shows pictures only through a signed address', async () => {
    const { id } = await createAccount();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    const url = new URL(fileUrl(await storeImage(id, 'PLAYER_PHOTO', png)));
    const fileId = url.pathname.split('/').pop()!;
    const { NextRequest } = await import('next/server');
    const open = async (address: string) =>
      (await picture(new NextRequest(address), { params: Promise.resolve({ fileId }) })).status;
    expect(await open(url.href)).toBe(200);
    url.searchParams.set('until', String(Date.now() + 1e12));
    expect(await open(url.href)).toBe(403);
    await expect(
      storeImage(id, 'PLAYER_PHOTO', new TextEncoder().encode('<svg onload=alert(1)>') as never),
    ).rejects.toThrow(/JPG/);
  });
});
