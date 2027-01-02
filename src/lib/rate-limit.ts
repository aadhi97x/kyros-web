/**
 * Request limits for the routes an outsider can reach.
 *
 * Addresses come from `x-forwarded-for`, which Vercel sets itself. Behind a
 * proxy that passes the caller's own header through, only the per-phone limits
 * can be relied on.
 */

import { createHmac, randomInt } from 'node:crypto';
import { prisma } from './db';
import { env } from './env';
import { ApiError } from './api/errors';

export interface Limit {
  name: string;
  /** Who is being counted. A limit without one is skipped. */
  key: string | null | undefined;
  max: number;
  minutes: number;
}

/** Counts this request against every limit, and refuses it if one is used up. */
export async function enforceLimits(limits: Limit[]): Promise<void> {
  const counted = await Promise.all(limits.filter(({ key }) => key).map(count));
  const waitMs = Math.max(0, ...counted);
  if (waitMs > 0) {
    throw new ApiError(
      'RATE_LIMITED',
      `Too many attempts. Try again in ${Math.ceil(waitMs / 60_000)} min.`,
    );
  }
}

/** How long to wait, or 0 while the limit is not used up. */
async function count({ name, key, max, minutes }: Limit): Promise<number> {
  const id = createHmac('sha256', env().JWT_SECRET).update(`${name}:${key}`).digest('hex');
  // One statement, so requests arriving together are all counted.
  const [row] = await prisma.$queryRaw<Array<{ count: number; resetsAt: Date }>>`
    INSERT INTO "rate_limits" AS r ("key", "count", "resetsAt")
    VALUES (${id}, 1, now() + make_interval(mins => ${minutes}::int))
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN r."resetsAt" <= now() THEN 1 ELSE r."count" + 1 END,
      "resetsAt" = CASE WHEN r."resetsAt" <= now() THEN excluded."resetsAt" ELSE r."resetsAt" END
    RETURNING "count", "resetsAt"
  `;

  // Nothing else clears these out, so a request now and then does.
  if (randomInt(200) === 0) {
    await prisma.rateLimit.deleteMany({ where: { resetsAt: { lt: new Date() } } });
  }

  return row && row.count > max ? Math.max(1, row.resetsAt.getTime() - Date.now()) : 0;
}
