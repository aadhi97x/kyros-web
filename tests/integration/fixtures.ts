import { NextRequest, type NextResponse } from 'next/server';
import { Prisma, type AccountRole, type AccountType } from '@prisma/client';
import { prisma } from '@/lib/db';
import { signAccessToken } from '@/lib/auth/jwt';
import {
  applyConfigPatch,
  defaultClubConfig,
  serialiseClubConfig,
  type ClubConfigPatch,
} from '@/domain/config/engine';
import { deriveIsMinor } from '@/domain/player/age';

export async function resetDatabase(): Promise<void> {
  // Ask the live connection, not the environment: the two can disagree when a
  // test is started with the wrong config, and this deletes everything.
  const [current] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
  if (!current?.name.endsWith('_test')) {
    throw new Error(`Refusing to wipe "${current?.name}": it is not a test database.`);
  }
  const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
    SELECT tablename FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
  `;
  const list = tables.map(({ tablename }) => `"${tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE ${list} CASCADE`);
}

// ---------------------------------------------------------------------------
// Calling route handlers
// ---------------------------------------------------------------------------

type RouteHandler<P> = (
  request: NextRequest,
  args: { params: Promise<P> },
) => Promise<NextResponse>;

export interface CallOptions<P> {
  method?: string;
  query?: Record<string, string>;
  body?: unknown;
  token?: string;
  ip?: string;
  params?: P;
}

/** Runs a route handler as Next.js would and returns what the client sees. */
export async function call<P>(handler: RouteHandler<P>, options: CallOptions<P> = {}) {
  const url = new URL('http://localhost/api/v1/test');
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);

  const response = await handler(
    new NextRequest(url, {
      method: options.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(options.ip ? { 'x-forwarded-for': options.ip } : {}),
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    }),
    { params: Promise.resolve(options.params ?? ({} as P)) },
  );

  const text = await response.text();
  const json = text ? (JSON.parse(text) as { data?: unknown; error?: { code: string } }) : null;
  return { status: response.status, data: json?.data, error: json?.error };
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

let sequence = 0;
const next = () => (sequence += 1);

export async function createAccount(
  over: { role?: AccountRole; type?: AccountType; passwordHash?: string } = {},
) {
  const n = next();
  const account = await prisma.account.create({
    data: {
      name: `Account ${n}`,
      phone: `+9190000${String(n).padStart(5, '0')}`,
      role: 'MEMBER',
      type: 'GUARDIAN',
      status: 'ACTIVE',
      phoneVerifiedAt: new Date(),
      ...over,
    },
  });
  const token = await signAccessToken({ sub: account.id, role: account.role });
  return { ...account, token };
}

export function yearsAgo(years: number): Date {
  const date = new Date();
  date.setFullYear(date.getFullYear() - years);
  return date;
}

export async function createPlayer(accountId: string, ageYears = 25) {
  const dateOfBirth = yearsAgo(ageYears);
  return prisma.playerProfile.create({
    data: {
      accountId,
      fullName: `Player ${next()}`,
      dateOfBirth,
      isMinor: deriveIsMinor(dateOfBirth),
    },
  });
}

/** A published club whose default flow goes straight from sign-up to payment. */
export async function createClub(
  over: { config?: ClubConfigPatch; capacity?: number } = {},
) {
  const n = next();
  const owner = await createAccount({ role: 'CLUB_OWNER', type: 'UNSET' });
  const coachAccount = await createAccount({ role: 'COACH', type: 'UNSET' });

  const config = applyConfigPatch(
    applyConfigPatch(defaultClubConfig(), {
      demo: { enabled: false, requiredBeforeEnrollment: false },
      enrollment: {
        batchAssignment: 'MEMBER_SELF_SELECT',
        approval: 'AUTO_CONFIRM_ON_PAYMENT',
        trialClassEnabled: false,
      },
    }),
    over.config ?? {},
  );

  const club = await prisma.club.create({
    data: {
      ownerAccountId: owner.id,
      name: `Club ${n}`,
      slug: `club-${n}`,
      status: 'PUBLISHED',
      publishedAt: new Date(),
      config: serialiseClubConfig(config) as Prisma.InputJsonObject,
    },
  });
  const centre = await prisma.centre.create({
    data: {
      clubId: club.id,
      name: 'Main ground',
      address: '1 Test Road',
      city: 'Kochi',
      latitude: 9.98,
      longitude: 76.28,
    },
  });
  const coach = await prisma.coach.create({
    data: { clubId: club.id, accountId: coachAccount.id, name: 'Test Coach' },
  });
  const batch = await prisma.batch.create({
    data: {
      clubId: club.id,
      centreId: centre.id,
      coachId: coach.id,
      name: 'Test batch',
      mode: 'ACADEMY',
      minAge: 5,
      maxAge: 60,
      capacity: over.capacity ?? 20,
      schedule: { create: { dayOfWeek: 1, startMinute: 960, endMinute: 1050 } },
    },
  });
  const pkg = await prisma.package.create({
    data: {
      clubId: club.id,
      batchId: batch.id,
      tierName: 'Monthly',
      mode: 'ACADEMY',
      billingType: 'MONTHLY',
      pricePaise: 200_000,
      addOns: { create: { name: 'Jersey', pricePaise: 50_000 } },
    },
  });

  return { club, owner, coachAccount, coach, centre, batch, pkg };
}
