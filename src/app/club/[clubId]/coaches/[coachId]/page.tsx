import { notFound } from 'next/navigation';
import { ActionForm, PictureField, Rows } from '@/components/form';
import { Empty, Field, Grid, PageTitle, Section, Tag } from '@/components/ui';
import { prisma } from '@/lib/db';
import { fileUrl } from '@/lib/files';
import { showDateTime } from '@/lib/ist';
import { clubPage } from '@/lib/pages';
import { plural } from '@/lib/words';
import { makeCoachLink, removeCoach, saveCoach } from '../../../actions';
import { blankTime, TIMES } from '@/components/times';

export const metadata = { title: 'Coach' };

export default async function CoachPage({ params }: { params: Promise<{ clubId: string; coachId: string }> }) {
  const { clubId } = await clubPage(params);
  const { coachId } = await params;
  const isNew = coachId === 'new';
  const [coach, centres] = await Promise.all([
    isNew
      ? null
      : prisma.coach.findFirst({
          where: { id: coachId, clubId },
          include: {
            centres: true,
            availability: true,
            checkIns: {
              orderBy: { checkedInAt: 'desc' },
              take: 20,
              include: { session: { select: { startsAt: true, batch: { select: { name: true } } } } },
            },
          },
        }),
    prisma.centre.findMany({ where: { clubId, isActive: true }, select: { id: true, name: true } }),
  ]);
  if (!isNew && !coach) notFound();
  const at = new Set(coach?.centres.map((row) => row.centreId));
  return (
    <>
      <PageTitle title={coach?.name ?? 'New coach'} back={{ href: `/club/${clubId}/coaches`, label: 'Coaches' }} />
      {coach && !coach.accountId && (
        <Section title="Give access" note="Your coach opens the link, chooses a password, and sees their own batches only.">
          <ActionForm action={makeCoachLink.bind(null, clubId, coach.id)} submit="Make a link" />
        </Section>
      )}
      <Section title="Details">
        <ActionForm action={saveCoach.bind(null, clubId, coach?.id ?? null)} submit={isNew ? 'Add coach' : 'Save'}>
          <PictureField name="photo" label="Photo" current={fileUrl(coach?.photoUrl ?? null)} />
          <Grid>
            <Field name="name" label="Name" value={coach?.name} required />
            <Field name="phone" label="Mobile number" type="tel" value={coach?.phone} hint="They sign in with this." />
            <Field name="email" label="Email" type="email" value={coach?.email} />
            <Field name="qualification" label="Qualification" value={coach?.qualification} placeholder="AIFF D licence" />
          </Grid>
          <Field name="bio" label="About" value={coach?.bio} rows={3} hint="Families see the photo, name, qualification and this text." />
          {centres.length > 0 && (
            <fieldset>
              <legend className="label mb-1">Coaches at</legend>
              <div className="flex flex-wrap gap-4">
                {centres.map((centre) => (
                  <label key={centre.id} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="centreIds" value={centre.id} defaultChecked={at.has(centre.id)} className="size-5" />
                    {centre.name}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <div>
            <p className="label mb-2">Hours they are available</p>
            <Rows
              name="availability"
              columns={TIMES}
              initial={(coach?.availability ?? []).map(({ dayOfWeek, startMinute, endMinute }) => ({ dayOfWeek, startMinute, endMinute }))}
              blank={blankTime}
              add="Add a day"
            />
          </div>
        </ActionForm>
      </Section>
      {coach && (
        <Section title="Check-ins at the ground">
          {coach.checkIns.length === 0 ? (
            <Empty>None yet. Coaches check in from the app when they arrive.</Empty>
          ) : (
            <ul className="divide-y divide-[var(--border)] text-sm">
              {coach.checkIns.map((row) => (
                <li key={row.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>
                    {row.session?.batch.name}, {showDateTime(row.checkedInAt)}
                  </span>
                  <span className="flex gap-2">
                    {(row.minutesLate ?? 0) > 0 && <Tag tone="warn">{plural(row.minutesLate!, 'minute')} late</Tag>}
                    {row.flaggedForReview && <Tag tone="bad">Away from the ground</Tag>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
      {coach?.isActive && (
        <ActionForm
          action={removeCoach.bind(null, clubId, coach.id)}
          submit="Remove this coach"
          confirm={`Remove ${coach.name}? They lose access to the club at once.`}
          button="btn btn-danger"
        />
      )}
    </>
  );
}
