import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { prisma } from '@/lib/db';
import { hashPassword } from '@/lib/auth/password';
import { createAccount, createClub, createPlayer, resetDatabase } from './fixtures';

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

const PASSWORD = 'dashboard-password';

async function signInAs(account: { id: string; phone: string }, password = PASSWORD) {
  await prisma.account.update({
    where: { id: account.id },
    data: { passwordHash: await hashPassword(PASSWORD) },
  });
  const { signIn } = await import('@/app/login/actions');
  const form = new FormData();
  form.set('phone', account.phone);
  form.set('password', password);
  return signIn(null, form);
}

async function render() {
  const { default: DashboardPage } = await import('@/app/dashboard/page');
  return renderToStaticMarkup(await DashboardPage());
}

/** A club with one paid-up member. */
async function createBusyClub(paidPaise: number) {
  const club = await createClub();
  const member = await createAccount();
  const player = await createPlayer(member.id);
  const membership = await prisma.membership.create({
    data: {
      playerProfileId: player.id,
      batchId: club.batch.id,
      packageId: club.pkg.id,
      status: 'ACTIVE',
      totalPaise: paidPaise,
      paidPaise,
    },
  });
  await prisma.payment.create({
    data: {
      accountId: member.id,
      membershipId: membership.id,
      type: 'MEMBERSHIP_FEE',
      status: 'SUCCEEDED',
      amountPaise: paidPaise,
      idempotencyKey: `payment-${membership.id}`,
    },
  });
  return { ...club, member };
}

describe('owner dashboard', () => {
  beforeEach(async () => {
    jar.clear();
    await resetDatabase();
  });

  it('sends a visitor who is not signed in to the sign-in page', async () => {
    await expect(render()).rejects.toThrow('redirect:/login');
  });

  it('shows an owner their own club and figures only', async () => {
    const mine = await createBusyClub(111_100);
    const other = await createBusyClub(222_200);
    await expect(signInAs(mine.owner)).rejects.toThrow('redirect:/dashboard');

    const page = await render();
    expect(page).toContain(mine.club.name);
    expect(page).toContain('1,111');
    expect(page).not.toContain(other.club.name);
    expect(page).not.toContain('3,333');
  });

  it('shows a platform admin every club', async () => {
    const [one, two] = [await createBusyClub(111_100), await createBusyClub(222_200)];
    await expect(signInAs(await createAccount({ role: 'PLATFORM_ADMIN' }))).rejects.toThrow(
      'redirect:/dashboard',
    );
    const page = await render();
    expect(page).toContain(one.club.name);
    expect(page).toContain(two.club.name);
    expect(page).toContain('3,333');
  });

  it('turns away coaches, members and wrong passwords without a session', async () => {
    const { coachAccount, member, owner } = await createBusyClub(100);
    expect(await signInAs(coachAccount)).toMatch(/club owners/);
    expect(await signInAs(member)).toMatch(/club owners/);
    expect(await signInAs(owner, 'wrong')).toMatch(/not right/);
    expect(jar.size).toBe(0);
    await expect(render()).rejects.toThrow('redirect:/login');
  });

  it('ends the session on sign-out, on suspension and when it expires', async () => {
    const { owner } = await createClub();
    const { signOut } = await import('@/app/login/actions');
    const signInAgain = () => expect(signInAs(owner)).rejects.toThrow('redirect:/dashboard');

    await signInAgain();
    const stolen = new Map(jar);
    await expect(signOut()).rejects.toThrow('redirect:/login');
    for (const [name, value] of stolen) jar.set(name, value);
    await expect(render()).rejects.toThrow('redirect:/login');

    await signInAgain();
    await prisma.refreshToken.updateMany({ data: { expiresAt: new Date(0) } });
    await expect(render()).rejects.toThrow('redirect:/login');

    await signInAgain();
    await prisma.account.update({ where: { id: owner.id }, data: { status: 'SUSPENDED' } });
    await expect(render()).rejects.toThrow('redirect:/login');
  });

  it('does not accept a session token of the app as a web session', async () => {
    const { owner } = await createClub();
    await expect(signInAs(owner)).rejects.toThrow('redirect:/dashboard');
    await prisma.refreshToken.updateMany({ data: { deviceId: 'some-phone' } });
    await expect(render()).rejects.toThrow('redirect:/login');
  });
});
