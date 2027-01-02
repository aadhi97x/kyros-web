import { ActionForm } from '@/components/form';
import { Check, Contact, Empty, Field, Fold, Grid, PageTitle, Section, Select, Tag } from '@/components/ui';
import { playerForStaff } from '@/domain/club/people';
import { parseClubConfigSafe } from '@/domain/config/engine';
import { formatInr } from '@/domain/money/pricing';
import { reportsWrittenBy } from '@/domain/player/reports';
import { prisma } from '@/lib/db';
import { addDays, istDay, showDate, showDay } from '@/lib/ist';
import { clubPage } from '@/lib/pages';
import { choices, MARKS, MEMBERSHIP, PAUSE_REASONS, PERIODS, plural, say } from '@/lib/words';
import { endMember, moveMember, pauseMember, resumeMember, sendReport, takeMoney, writeReport, writeTo } from '../../../actions';
import { SkillFields } from '../../skills';
import { TakePayment } from '../../take-payment';

export const metadata = { title: 'Player' };

export default async function PlayerPage({ params }: { params: Promise<{ clubId: string; playerId: string }> }) {
  const { actor, clubId, owner } = await clubPage(params, false);
  const { playerId } = await params;
  const [player, reports, batches, club] = await Promise.all([
    playerForStaff(actor, clubId, playerId),
    reportsWrittenBy(clubId, playerId),
    prisma.batch.findMany({ where: { clubId, isActive: true }, orderBy: { name: 'asc' } }),
    prisma.club.findUniqueOrThrow({ where: { id: clubId }, select: { config: true } }),
  ]);
  const { config } = parseClubConfigSafe(club.config);
  const current = player.memberships.filter((row) => !['CANCELLED', 'EXPIRED'].includes(row.status));
  const past = player.memberships.filter((row) => ['CANCELLED', 'EXPIRED'].includes(row.status));
  const training = current.filter((row) => ['ACTIVE', 'PAUSED'].includes(row.status));
  const came = player.attendances.filter((row) => ['PRESENT', 'LATE'].includes(row.status)).length;
  const counted = player.attendances.filter((row) => row.status !== 'EXCUSED').length;
  const tomorrow = addDays(istDay(), 1);

  return (
    <>
      <PageTitle title={player.fullName} back={{ href: `/club/${clubId}/members`, label: 'Members' }} />
      <Section
        title="About"
        action={
          config.communication.chatEnabled &&
          config.communication.directChatEnabled && (
            <ActionForm action={writeTo.bind(null, clubId, player.account.id)} submit="Message the family" button="btn btn-quiet btn-small" />
          )
        }
      >
        <div className="flex gap-5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {player.photoUrl && <img src={player.photoUrl} alt="" className="size-24 rounded-xl object-cover" />}
          <dl className="grid flex-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <Fact label="Born">{showDate(player.dateOfBirth)}, {player.ageYears} years</Fact>
            <Fact label={player.isMinor ? 'Parent or guardian' : 'Contact'}>
              <Contact name={player.account.name} phone={player.account.phone} />
            </Fact>
            {player.positions.length > 0 && <Fact label="Positions">{player.positions.join(', ')}</Fact>}
            {player.preferredFoot && <Fact label="Foot">{say({}, player.preferredFoot)}</Fact>}
            {player.medicalShared ? (
              <>
                <Fact label="Medical">{player.medicalNotes || 'Nothing noted'}</Fact>
                {player.emergencyPhone && (
                  <Fact label="In an emergency">
                    <Contact
                      name={`${player.emergencyName ?? ''}${player.emergencyRelation ? ` (${player.emergencyRelation})` : ''}`}
                      phone={player.emergencyPhone}
                    />
                  </Fact>
                )}
              </>
            ) : (
              <Fact label="Medical">The family has not agreed to share this.</Fact>
            )}
          </dl>
        </div>
      </Section>

      {current.map((row) => (
        <Section key={row.id} title={row.batch.name} action={<Tag tone={row.status === 'ACTIVE' ? 'good' : 'warn'}>{MEMBERSHIP[row.status as 'ACTIVE']}</Tag>}>
          <p className="text-sm">
            {row.package.tierName}
            {row.startDate && `, since ${showDate(row.startDate)}`}
            {row.batch.mode === 'CREDITS' && row.creditsRemaining !== null && ` · ${plural(row.creditsRemaining, 'session')} left`}
            {row.cancellationEffectiveAt && ` · leaves on ${showDate(row.cancellationEffectiveAt)}`}
          </p>
          {owner && row.instalments.length > 0 && (
            <div className="table-wrap mt-3">
              <table className="data">
                <tbody>
                  {row.instalments.map((fee) => (
                    <tr key={fee.id}>
                      <td>{fee.label ?? 'Fee'}</td>
                      <td>{formatInr(fee.amountPaise)}</td>
                      <td>
                        {fee.paidAt ? (
                          <Tag tone="good">Paid {showDate(fee.paidAt)}</Tag>
                        ) : (
                          <Tag tone={fee.overdue ? 'bad' : 'warn'}>Due {showDate(fee.dueDate)}</Tag>
                        )}
                      </td>
                      <td>{!fee.paidAt && row.status !== 'PENDING_APPROVAL' && <TakePayment action={takeMoney.bind(null, { instalmentId: fee.id })} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {owner && (
            <div className="mt-4 flex flex-wrap items-start gap-3">
              {row.status === 'ACTIVE' && (
                <>
                  <Fold label="Move to another batch">
                    <ActionForm action={moveMember.bind(null, row.id)} submit="Move">
                      <Select
                        name="batchId"
                        label="New batch"
                        options={batches
                          .filter((batch) => batch.id !== row.batch.id && batch.mode === row.batch.mode)
                          .map((batch) => ({ value: batch.id, label: `${batch.name} (${batch.activeCount} of ${batch.capacity})` }))}
                      />
                    </ActionForm>
                  </Fold>
                  {config.pause.allowed && (
                    <Fold label="Pause">
                      <ActionForm action={pauseMember.bind(null, row.id)} submit="Pause">
                        <Grid>
                          <Field name="from" label="First day off" type="date" min={tomorrow} required />
                          <Field name="until" label="Back on" type="date" min={tomorrow} required />
                        </Grid>
                        <Select
                          name="reason"
                          label="Reason"
                          options={choices(PAUSE_REASONS).filter(({ value }) => config.pause.acceptedReasons.includes(value as 'INJURY'))}
                        />
                        <Check name="proof" label="I have seen a doctor’s note" />
                      </ActionForm>
                    </Fold>
                  )}
                </>
              )}
              {row.status === 'PAUSED' && <ActionForm action={resumeMember.bind(null, row.id)} submit="End the pause now" button="btn btn-quiet btn-small" />}
              {['ACTIVE', 'PAUSED', 'PENDING_PAYMENT'].includes(row.status) && !row.cancellationEffectiveAt && (
                <Fold label="End membership" danger>
                  <ActionForm
                    action={endMember.bind(null, row.id)}
                    submit="End membership"
                    confirm={`End ${player.fullName}’s membership of ${row.batch.name}?`}
                  >
                    <Field name="reason" label="Reason" hint="The family sees this." />
                    <Check name="now" label="End it today" hint="Otherwise it ends after your club’s notice period." />
                  </ActionForm>
                </Fold>
              )}
            </div>
          )}
        </Section>
      ))}

      <Section title="Attendance" note={counted > 0 ? `Came to ${came} of the last ${counted}.` : undefined}>
        {player.attendances.length === 0 ? (
          <Empty>Nothing marked yet.</Empty>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {player.attendances.map((row) => (
              <li key={row.sessionId}>
                <Tag tone={{ PRESENT: 'good', LATE: 'warn', ABSENT: 'bad' }[row.status as string] as 'good'}>
                  {showDay(row.startsAt)}: {MARKS[row.status]}
                </Tag>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Reports">
        {reports.length === 0 && <Empty>None yet.</Empty>}
        <ul className="divide-y divide-[var(--border)]">
          {reports.map((report) => (
            <li key={report.id} className="py-3">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <strong>{say(PERIODS, report.period)}</strong>
                <span className="muted">
                  {report.coachName}, {showDate(report.createdAt)}
                </span>
                {!report.publishedAt && <Tag tone="warn">Draft</Tag>}
              </p>
              {report.notes && <p className="mt-1 whitespace-pre-line">{report.notes}</p>}
              <p className="muted mt-1 text-sm">
                {Object.entries(report.skillRatings ?? {})
                  .map(([skill, rating]) => `${skill} ${rating}/5`)
                  .join(' · ')}
              </p>
              {!report.publishedAt && (
                <div className="mt-2">
                  <ActionForm action={sendReport.bind(null, report.id)} submit="Send to the family" button="btn btn-quiet btn-small" />
                </div>
              )}
            </li>
          ))}
        </ul>
        {training.length > 0 &&
          (!player.mayAssess ? (
            <p className="muted mt-3 text-sm">The family has not agreed to coach reports, so none can be written.</p>
          ) : !actor.coachIdByClub[clubId] ? (
            <p className="muted mt-3 text-sm">Only coaches write reports. Add yourself under Coaches if you coach too.</p>
          ) : (
            <div className="mt-4">
              <Fold label="Write a report">
                <ActionForm action={writeReport.bind(null, playerId)} submit="Save" clears>
                  <Grid>
                    <Select name="batchId" label="Batch" options={training.map((row) => ({ value: row.batch.id, label: row.batch.name }))} />
                    <Select name="period" label="Kind" options={choices(PERIODS)} />
                  </Grid>
                  <SkillFields />
                  <Field name="notes" label="Notes for the family" rows={4} maxLength={4000} />
                  <Check name="publish" label="Send to the family now" checked />
                </ActionForm>
              </Fold>
            </div>
          ))}
      </Section>

      {past.length > 0 && (
        <Section title="Earlier">
          <ul className="text-sm">
            {past.map((row) => (
              <li key={row.id} className="py-1">
                {row.batch.name}, {row.package.tierName}
                <span className="muted">
                  {row.startDate && ` from ${showDate(row.startDate)}`}
                  {row.endDate && ` to ${showDate(row.endDate)}`}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt className="muted">{label}</dt>
    <dd className="font-medium">{children}</dd>
  </div>
);
