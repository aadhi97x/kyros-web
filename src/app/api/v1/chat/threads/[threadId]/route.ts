import { z } from 'zod';
import { noContent } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { muteThread } from '@/domain/chat/service';

export const PATCH = authedRoute<{ threadId: string }>(async ({ request, actor, params }) => {
  const { muted } = await parseBody(request, z.object({ muted: z.boolean() }));
  await muteThread(actor, params.threadId, muted);
  return noContent();
});
