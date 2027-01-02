import Link from 'next/link';
import { Empty, PageTitle, Tag } from '@/components/ui';
import { clubMembers } from '@/domain/club/people';
import { formatInr } from '@/domain/money/pricing';
import { prisma } from '@/lib/db';
import { showDate } from '@/lib/ist';
import { clubPage, pick, type Query } from '@/lib/pages';
import { choices, MEMBERSHIP, plural } from '@/lib/words';

export const metadata = { title: 'Members' };

const TONES: Record<string, 'good' | 'warn' | undefined> = {
  ACTIVE: 'good',
  PENDING_PAYMENT: 'warn',
  PENDING_APPROVAL: 'warn',
  PAUSED: 'warn',
};

export default async function MembersPage({ params, searchParams }: { params: Promise<{ clubId: string }>; searchParams: Query }) {
  const { actor, clubId, owner } = await clubPage(params, false);
  const query = await searchParams;
  const [q, batchId, asked] = [pick(query, 'q'), pick(query, 'batch'), pick(query, 'status')];
  const status = asked && asked in MEMBERSHIP ? asked : undefined;
  const [members, batches] = await Promise.all([
    clubMembers(actor, clubId, { q, batchId, status }),
    prisma.batch.findMany({
      where: { clubId, isActive: true, ...(owner ? {} : { coachId: actor.coachIdByClub[clubId] }) },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
  ]);
  return (
    <>
      <PageTitle title="Members">
        {owner && (
          <>
            <a className="btn btn-quiet" href={`/club/${clubId}/export/members`}>
              Download list
            </a>
            <Link className="btn" href={`/club/${clubId}/invite`}>
              Invite families
            </Link>
          </>
        )}
      </PageTitle>
      <form className="mb-5 flex flex-wrap gap-2">
        <input name="q" defaultValue={q} aria-label="Name or number" placeholder="Name or number" className="field mt-0 w-auto flex-1" />
        <select name="batch" aria-label="Batch" defaultValue={batchId} className="field mt-0 w-auto">
          <option value="">Every batch</option>
          {batches.map((batch) => (
            <option key={batch.id} value={batch.id}>
              {batch.name}
            </option>
          ))}
        </select>
        <select name="status" aria-label="Status" defaultValue={status} className="field mt-0 w-auto">
          <option value="">Current</option>
          {choices(MEMBERSHIP)
            .filter((option) => option.value !== 'EXPIRED')
            .map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
        </select>
        <button className="btn btn-quiet">Show</button>
      </form>
      {members.length === 0 ? (
        <Empty>
          {q || batchId || status ? 'Nobody matches.' : 'No members yet. Invite the families you already train, or wait for them to find you.'}
        </Empty>
      ) : (
        <div className="card table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>{plural(members.length, 'membership')}</th>
                <th>Batch</th>
                <th>Status</th>
                {owner && <th>Owed</th>}
                <th>Contact</th>
              </tr>
            </thead>
            <tbody>
              {members.map((row) => (
                <tr key={row.membershipId}>
                  <td>
                    <Link className="link" href={`/club/${clubId}/members/${row.player.id}`}>
                      {row.player.fullName}
                    </Link>
                    <span className="muted block text-sm">{row.player.ageYears} years</span>
                  </td>
                  <td>
                    {row.batch.name}
                    <span className="muted block text-sm">{row.packageName}</span>
                  </td>
                  <td>
                    <Tag tone={TONES[row.status]}>{MEMBERSHIP[row.status as 'ACTIVE']}</Tag>
                    {row.endsOn && <span className="muted block text-sm">until {showDate(row.endsOn)}</span>}
                  </td>
                  {owner && (
                    <td>
                      {row.owedPaise > 0 ? formatInr(row.owedPaise) : <span className="muted">Nothing</span>}
                      {row.overdue && (
                        <span className="block">
                          <Tag tone="bad">Past due</Tag>
                        </span>
                      )}
                    </td>
                  )}
                  <td>
                    {row.account.name}
                    <a className="link block" href={`tel:${row.account.phone}`}>
                      {row.account.phone}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
