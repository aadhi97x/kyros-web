import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/form';
import { Refresh } from '@/components/refresh';
import { Empty, PageTitle } from '@/components/ui';
import { myThreads, readThread } from '@/domain/chat/service';
import { fileUrl } from '@/lib/files';
import { showDateTime } from '@/lib/ist';
import { clubPage } from '@/lib/pages';
import { say, unsay } from '../../../actions';

export const metadata = { title: 'Messages' };

export default async function ThreadPage({ params }: { params: Promise<{ clubId: string; threadId: string }> }) {
  const { actor, clubId } = await clubPage(params, false);
  const { threadId } = await params;
  const thread = (await myThreads(actor, clubId)).find((row) => row.id === threadId);
  if (!thread) notFound();
  const messages = await readThread(actor, threadId);
  return (
    <>
      <PageTitle title={thread.title} back={{ href: `/club/${clubId}/messages`, label: 'Messages' }} />
      <Refresh seconds={8} />
      {/* Newest at the bottom, and the list starts there. */}
      <div className="card flex h-[55vh] flex-col-reverse overflow-y-auto p-4">
        <ul className="space-y-3">
          {messages.map((message) => {
            const mine = message.senderAccount.id === actor.accountId;
            return (
              <li key={message.id} className={`flex ${mine ? 'justify-end' : ''}`}>
                <div className={`max-w-[85%] rounded-xl px-3 py-2 ${mine ? 'bg-[var(--good-bg)]' : 'bg-[var(--sunken)]'}`}>
                  <p className="muted text-xs">
                    {mine ? 'You' : message.senderAccount.name}, {showDateTime(message.createdAt)}
                  </p>
                  {message.attachmentUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={fileUrl(message.attachmentUrl) ?? ''} alt="" className="my-1 max-h-60 rounded-lg" />
                  )}
                  <p className="break-words whitespace-pre-line">{message.body}</p>
                  <ActionForm action={unsay.bind(null, message.id)} submit="Remove" confirm="Remove this message for everyone?" button="muted text-xs hover:underline" />
                </div>
              </li>
            );
          })}
        </ul>
        {messages.length === 0 && <Empty>Say hello.</Empty>}
      </div>
      <div className="mt-3">
        <ActionForm action={say.bind(null, threadId)} submit="Send" clears className="flex flex-wrap items-end gap-2">
          <textarea name="body" aria-label="Message" rows={2} maxLength={4000} required className="field mt-0 w-auto flex-1" />
        </ActionForm>
      </div>
    </>
  );
}
