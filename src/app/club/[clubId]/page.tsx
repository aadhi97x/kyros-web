import Link from 'next/link';
import { Contact, Empty, PageTitle, Section, Tag } from '@/components/ui';
import { ActionForm } from '@/components/form';
import { absenteeFollowUpList } from '@/domain/attendance/service';
import { clubOverview } from '@/domain/club/analytics';
import { setupProgress } from '@/domain/club/manage';
import { staffSessions } from '@/domain/club/people';
import { formatInr } from '@/domain/money/pricing';
import { addDays, istDay, istTime, showDay, showTime } from '@/lib/ist';
import { clubPage } from '@/lib/pages';
import { plural } from '@/lib/words';
import { setListed } from '../actions';

const STEP_PAGE: Record<string, string> = {
  club: 'settings',
  centres: 'centres/new',
  coaches: 'coaches/new',
  batches: 'batches',
  packages: 'packages',
  payments: 'settings#paid',
};

export default async function TodayPage({ params }: { params: Promise<{ clubId: string }> }) {
  const { actor, clubId, owner } = await clubPage(params, false);
  const today = istDay();
  const [sessions, absentees, overview, setup] = await Promise.all([
    staffSessions(actor, { from: istTime(today), to: istTime(addDays(today, 1)), clubId }),
    absenteeFollowUpList(clubId, owner ? undefined : actor.coachIdByClub[clubId]),
    owner ? clubOverview(actor, clubId) : null,
    owner ? setupProgress(clubId) : null,
  ]);
  const at = (path: string) => `/club/${clubId}/${path}`;
  const todo = overview
    ? [
        [overview.toConfirm, plural(overview.toConfirm, 'payment') + ' to confirm', at('payments')],
        [overview.refunds, plural(overview.refunds, 'refund') + ' to send', at('payments')],
        [overview.approvals, plural(overview.approvals, 'player') + ' waiting for approval', at('joining')],
        [overview.placements, plural(overview.placements, 'player') + ' to give a batch', at('joining')],
        [overview.demosToWrite, plural(overview.demosToWrite, 'demo') + ' without feedback', at('demos')],
        [overview.idChecks, plural(overview.idChecks, 'parent') + ' waiting for an ID check', at('id-check')],
        [
          overview.overdueCount,
          `${plural(overview.overdueCount, 'fee')} past due, ${formatInr(overview.overduePaise)} in all`,
          at('payments?show=due'),
        ],
      ].filter(([count]) => Number(count) > 0)
    : [];

  return (
    <>
      <PageTitle title={showDay(new Date())} />

      {setup && setup.status !== 'PUBLISHED' && (
        <Section
          title={setup.ready ? 'Ready to go live' : 'Before families can join'}
          note={setup.ready ? 'Everything is in place. Once live, your club appears in the listing and families can join.' : undefined}
        >
          <ul className="mb-4 space-y-2">
            {setup.steps.map((step) => (
              <li key={step.key} className="flex flex-wrap items-center gap-2">
                <Tag tone={step.done ? 'good' : 'warn'}>{step.done ? 'Done' : 'To do'}</Tag>
                {step.done ? (
                  step.label
                ) : (
                  <Link className="link" href={at(STEP_PAGE[step.key] ?? 'settings')}>
                    {step.need}
                  </Link>
                )}
              </li>
            ))}
          </ul>
          {setup.ready && <ActionForm action={setListed.bind(null, clubId, true)} submit="Put the club live" />}
        </Section>
      )}

      {overview && (
        <dl className="card mb-5 grid grid-cols-2 sm:grid-cols-4">
          {(
            [
              ['Members', String(overview.members), at('members')],
              ['Paused', String(overview.paused), at('members?status=PAUSED')],
              ['On waitlists', String(overview.waitlisted), at('joining')],
              ['Received this month', formatInr(overview.monthPaise), at('payments')],
            ] as const
          ).map(([label, value, href]) => (
            <Link key={label} href={href} className="p-4 hover:bg-[var(--sunken)]">
              <dt className="muted text-sm">{label}</dt>
              <dd className="mt-1 text-2xl font-bold tabular-nums">{value}</dd>
            </Link>
          ))}
        </dl>
      )}

      {overview && (
        <Section title="Waiting for you">
          {todo.length === 0 ? (
            <Empty>Nothing right now.</Empty>
          ) : (
            <ul className="space-y-1.5">
              {todo.map(([, label, href]) => (
                <li key={label}>
                  <Link className="link" href={String(href)}>
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      <Section title="Training today">
        {sessions.length === 0 ? (
          <Empty>No training today.</Empty>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {sessions.map((session) => (
              <li key={session.id}>
                <Link href={at(`schedule/${session.id}`)} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <span>
                    <strong>{session.batch.name}</strong>
                    <span className="muted block text-sm">
                      {showTime(session.startsAt)} · {session.centre.name} · {session.coach?.name ?? 'no coach'}
                    </span>
                  </span>
                  {session.status === 'CANCELLED' ? (
                    <Tag tone="bad">Called off</Tag>
                  ) : session.attendanceComplete ? (
                    <Tag tone="good">Attendance done</Tag>
                  ) : (
                    <span className="link text-sm">Mark attendance</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {absentees.length > 0 && (
        <Section title="Missing lately" note="Players who have missed several sessions. A call now often keeps them.">
          <ul className="divide-y divide-[var(--border)]">
            {absentees.map((row) => (
              <li key={row.playerProfileId + row.batchId} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>
                  <Link className="font-semibold hover:underline" href={at(`members/${row.playerProfileId}`)}>
                    {row.playerName}
                  </Link>
                  <span className="muted block text-sm">
                    {row.batchName}, missed {row.missedCount}
                  </span>
                </span>
                <Contact name={row.accountName} phone={row.accountPhone} />
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}
