import { z } from 'zod';
import { created } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { enforceLimits } from '@/lib/rate-limit';
import { fileUrl, storeImage } from '@/lib/files';

const bodySchema = z.object({
  kind: z.enum(['PLAYER_PHOTO', 'COACH_PHOTO', 'CLUB_LOGO', 'VENUE_PHOTO']),
  base64: z.string().min(1).max(2_100_000, 'That picture is too large. Use one under 1.5 MB.'),
});

/** POST /api/v1/files: upload a picture, then send its `file` value with the record. */
export const POST = authedRoute(async ({ request, actor }) => {
  const { kind, base64 } = await parseBody(request, bodySchema);
  await enforceLimits([{ name: 'upload', key: actor.accountId, max: 60, minutes: 60 }]);
  const file = await storeImage(actor.accountId, kind, new Uint8Array(Buffer.from(base64, 'base64')));
  return created({ file, url: fileUrl(file) });
});
