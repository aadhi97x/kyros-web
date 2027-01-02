import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm, Rows } from '@/components/form';
import { Empty, Field, Grid, PageTitle, Section, Select } from '@/components/ui';
import { batchHistory, syllabusOf } from '@/domain/club/people';
import { prisma } from '@/lib/db';
import { showDay } from '@/lib/ist';
import { clubPage } from '@/lib/pages';
import { BATCH_TYPES, choices, LEVELS, MODES } from '@/lib/words';
import { closeBatch, saveBatch, saveSyllabus } from '../../../actions';
import { TIMES, blankTime } from '@/components/times';

export const metadata = { title: 'Batch' };

export default async function BatchPage({ params }: { params: Promise<{ clubId: string; batchId: string }> }) {
  const { actor, clubId, owner } = await clubPage(params, false);
  const { batchId } = await params;
  const isNew = batchId === 'new';
  if (isNew && !owner) notFound();
  const [batch, centres, coaches] = await Promise.all([
    isNew
      ? null
      : prisma.batch.findFirst({
          where: { id: batchId, clubId, ...(owner ? {} : { coachId: actor.coachIdByClub[clubId] }) },
          include: { schedule: { orderBy: [{ dayOfWeek: 'asc' }, { startMinute: 'asc' }] } },
        }),
    prisma.centre.findMany({ where: { clubId, isActive: true }, select: { id: true, name: true } }),
    prisma.coach.findMany({ where: { clubId, isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
  ]);
  if (!isNew && !batch) notFound();
  const history = batch ? await batchHistory(actor, batch.id) : [];

  return (
    <>
      <PageTitle title={batch?.name ?? 'New batch'} back={{ href: `/club/${clubId}/batches`, label: 'Batches' }}>
        {batch && (
          <Link className="btn btn-quiet" href={`/club/${clubId}/members?batch=${batch.id}`}>
            {batch.activeCount} of {batch.capacity} players
          </Link>
        )}
      </PageTitle>
      {owner && (
        <Section title="Details">
          <ActionForm action={saveBatch.bind(null, clubId, batch?.id ?? null)} submit={isNew ? 'Create batch' : 'Save'}>
            <Field name="name" label="Name" value={batch?.name} placeholder="Under 12 evening" required />
            <Grid>
              <Select name="centreId" label="Ground" value={batch?.centreId} options={centres.map((c) => ({ value: c.id, label: c.name }))} required />
              <Select
                name="coachId"
                label="Coach"
                value={batch?.coachId}
                options={[{ value: '', label: 'Not decided' }, ...coaches.map((c) => ({ value: c.id, label: c.name }))]}
              />
            </Grid>
            <Grid cols={3}>
              <Field name="minAge" label="Youngest" type="number" min={3} max={80} value={batch?.minAge} required />
              <Field name="maxAge" label="Oldest" type="number" min={3} max={99} value={batch?.maxAge} required />
              <Field name="capacity" label="Places" type="number" min={1} max={500} value={batch?.capacity ?? 20} required />
              <Select name="skillLevel" label="Level" value={batch?.skillLevel} options={choices(LEVELS)} />
              <Select name="type" label="Who it is for" value={batch?.type} options={choices(BATCH_TYPES)} />
              <Select
                name="mode"
                label="How players attend"
                value={batch?.mode}
                options={choices(MODES)}
                hint="Regular: everyone comes to every session. Per session: players book the ones they want."
              />
            </Grid>
            <div>
              <p className="label mb-2">Training times</p>
              <Rows
                name="schedule"
                columns={TIMES}
                initial={(batch?.schedule ?? []).map(({ dayOfWeek, startMinute, endMinute }) => ({ dayOfWeek, startMinute, endMinute }))}
                blank={blankTime}
                add="Add a day"
              />
            </div>
            <Field name="entryRules" label="What players need to know before joining" value={batch?.entryRules} rows={2} />
          </ActionForm>
        </Section>
      )}

      {batch && (
        <Section title="Syllabus" note="The topics of the season. Coaches pick one for each session.">
          <ActionForm action={saveSyllabus.bind(null, batch.id)}>
            <Rows
              name="modules"
              columns={[
                { key: 'title', label: 'Topic', type: 'text' },
                { key: 'detail', label: 'Details', type: 'text', wide: true },
              ]}
              initial={syllabusOf(batch.syllabus)}
              blank={{ title: '', detail: '' }}
              add="Add a topic"
            />
          </ActionForm>
        </Section>
      )}

      {batch && (
        <Section title="Past sessions">
          {history.length === 0 ? (
            <Empty>None yet.</Empty>
          ) : (
            <div className="table-wrap max-h-96 overflow-y-auto">
              <table className="data">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Came</th>
                    <th>Topic</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((session) => (
                    <tr key={session.id}>
                      <td>
                        <Link className="link" href={`/club/${clubId}/schedule/${session.id}`}>
                          {showDay(session.startsAt)}
                        </Link>
                      </td>
                      <td>
                        {session.status === 'CANCELLED'
                          ? 'Called off'
                          : session.attendances.length === 0
                            ? 'Not marked'
                            : `${session.attendances.filter((row) => ['PRESENT', 'LATE'].includes(row.status)).length} of ${session.attendances.length}`}
                      </td>
                      <td>{session.syllabusModule}</td>
                      <td>{session.notes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      )}

      {owner && batch && (
        <ActionForm
          action={closeBatch.bind(null, clubId, batch.id)}
          submit="Close this batch"
          confirm={`Close ${batch.name}? It disappears from your listing and its coming sessions are removed.`}
          button="btn btn-danger"
        />
      )}
    </>
  );
}
