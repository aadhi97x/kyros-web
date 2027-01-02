import { afterAll, vi } from 'vitest';
import { integrationEnv } from './test-env';

Object.assign(process.env, integrationEnv());

// Route handlers run here without Next.js around them, so `after` has no request
// to wait for: run the work straight away.
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (work: () => unknown) => void work(),
}));

afterAll(async () => {
  const { prisma } = await import('@/lib/db');
  await prisma.$disconnect();
});
