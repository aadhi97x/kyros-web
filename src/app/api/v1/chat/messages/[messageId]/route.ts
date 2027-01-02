import { noContent } from '@/lib/api/response';
import { authedRoute } from '@/lib/api/handler';
import { removeMessage } from '@/domain/chat/service';

/** DELETE: your own message, or any in a group you run. */
export const DELETE = authedRoute<{ messageId: string }>(async ({ actor, params }) => {
  await removeMessage(actor, params.messageId);
  return noContent();
});
