import Link from 'next/link';
import { Empty, PageTitle } from '@/components/ui';
import { Refresh } from '@/components/refresh';
import { myThreads } from '@/domain/chat/service';
import { showDateTime } from '@/lib/ist';
import { clubPage } from '@/lib/pages';

export const metadata = { title: 'Messages' };

export default async function MessagesPage({ params }: { params: Promise<{ clubId: string }> }) {
  const { actor, clubId } = await clubPage(params, false);
  const threads = await myThreads(actor, clubId);
  return (
    <>
      <PageTitle title="Messages" />
      <Refresh seconds={20} />
      {threads.length === 0 ? (
        <Empty>Each batch gets its own group once it has a coach. To write to one family, open the player.</Empty>
      ) : (
        <ul className="card divide-y divide-[var(--border)]">
          {threads.map((thread) => (
            <li key={thread.id}>
              <Link href={`/club/${clubId}/messages/${thread.id}`} className="flex items-center justify-between gap-3 p-4 hover:bg-[var(--sunken)]">
                <span className="min-w-0">
                  <strong>{thread.title}</strong>
                  <span className="muted block truncate text-sm">
                    {thread.lastMessage
                      ? `${thread.lastMessage.senderAccount.name}: ${thread.lastMessage.body || 'Photo'}`
                      : 'No messages yet'}
                  </span>
                </span>
                <span className="muted shrink-0 text-right text-xs">
                  {thread.lastMessage && showDateTime(thread.lastMessage.createdAt)}
                  {thread.unreadCount > 0 && (
                    <span className="block">
                      <span className="tag tag-good">{thread.unreadCount} new</span>
                    </span>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
