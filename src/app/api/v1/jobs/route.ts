import { timingSafeEqual } from 'node:crypto';
import { ApiError } from '@/lib/api/errors';
import { ok } from '@/lib/api/response';
import { route } from '@/lib/api/handler';
import { env } from '@/lib/env';
import { runJobs } from '@/domain/jobs';

export const maxDuration = 60;

/** GET /api/v1/jobs: called by Vercel every day, with the secret it was given. */
export const GET = route(async ({ request }) => {
  const secret = env().CRON_SECRET;
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(request.headers.get('authorization') ?? '');
  if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw ApiError.unauthenticated();
  }
  return ok(await runJobs());
});
