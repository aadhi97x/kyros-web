import { afterAll } from 'vitest';
import { integrationEnv } from './test-env';

Object.assign(process.env, integrationEnv());

afterAll(async () => {
  const { prisma } = await import('@/lib/db');
  await prisma.$disconnect();
});
