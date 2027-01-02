import { ActionForm } from '@/components/form';
import { Check, Contact, Empty, Field, Fold, Grid, PageTitle, Section, Select, Tag } from '@/components/ui';
import { parseClubConfigSafe } from '@/domain/config/engine';
import { staffDemos } from '@/domain/demo/service';
import { formatInr } from '@/domain/money/pricing';
import { ageInYearsOn } from '@/domain/player/age';
import { prisma } from '@/lib/db';
import { istDay, showDateTime, showTime } from '@/lib/ist';
import { clubPage } from '@/lib/pages';
import { plural } from '@/lib/words';
import Link from 'next/link';
import { addDemos, demoFeedback, dropDemo, takeMoney } from '../../actions';
import { batchAndPackage } from '../choices';
import { SkillFields } from '../skills';
import { TakePayment } from '../take-payment';

export const metadata = { title: 'Demos' };

export default async function DemosPage({ params }: { params: Promise<{ clubId: string }> }) {
  const { actor, clubId, owner } = await clubPage(params, false);
  const now = new Date();
  const [demos, slots, centres, options, club] = await Promise.all([
    staffDemos(actor, clubId),
    prisma.demoSlot.findMany({
      where: { clubId, isActive: true, startsAt: { gt: now } },
      orderBy: { startsAt: 'asc' },
      include: { centre: { select: { name: true } } },
      take: 100,
    }),
    prisma.centre.findMany({ where: { clubId, isActive: true }, select: { id: true, name: true } }),
    batchAndPackage(clubId),
    prisma.club.findUniqueOrThrow({ where: { id: clubId }, select: { config: true } }),
  ]);
  const { demo: rules } = parseClubConfigSafe(club.config).config;
  const coming = demos.filter((demo) => demo.scheduledAt > now);
  const done = demos.filter((demo) => demo.scheduledAt <= now).reverse();

  const row = (demo: (typeof demos)[number]) => (
    <li key={demo.id} className="py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <strong>{demo.player.fullName}</strong>
          <span className="muted">, {ageInYearsOn(demo.player.dateOfBirth)} years</span>
          <div className="text-sm">
            <Contact name={demo.parentName} phone={demo.parentPhone} />
          </div>
          {demo.player.medicalNotes && <p className="mt-1 text-sm text-[var(--warn)]">Medical: {demo.player.medicalNotes}</p>}
        </div>
        <p className="text-sm">
          {showDateTime(demo.scheduledAt)}
          <span className="muted block">{[demo.centreName, demo.intendedBatchName].filter(Boolean).join(' · ')}</span>
        </p>
        <div className="flex flex-wrap gap-2">
          {demo.feePaise > 0 && (
            <Tag tone={demo.feePaid ? 'good' : 'warn'}>
              {formatInr(demo.feePaise)} {demo.feePaid ? 'paid' : 'to pay'}
            </Tag>
          )}
          {demo.status === 'NO_SHOW' && <Tag tone="bad">Did not come</Tag>}
        </div>
      </div>
      {demo.feedback && <p className="mt-2 text-sm whitespace-pre-line">{demo.feedback}</p>}
      <div className="mt-3 flex flex-wrap items-start gap-3">
        {owner && demo.feePaise > 0 && !demo.feePaid && <TakePayment action={takeMoney.bind(null, { demoBookingId: demo.id })} />}
        {demo.scheduledAt <= now && (
          <Fold label={demo.feedbackRecorded ? 'Change feedback' : 'Write feedback'} open={!demo.feedbackRecorded}>
            <ActionForm action={demoFeedback.bind(null, demo.id)} submit="Send to the family">
              <Field name="coachFeedback" label="How did it go?" value={demo.feedback} rows={3} />
              <SkillFields />
              <Select
                name="choice"
                label="Best place for this player"
                value={[demo.recommendedBatchId, demo.recommendedPackageId].filter(Boolean).join(':')}
                options={[{ value: '', label: 'No suggestion' }, ...options]}
              />
              <Check name="missed" label="They did not come" />
            </ActionForm>
          </Fold>
        )}
      </div>
    </li>
  );

  return (
    <>
      <PageTitle title="Demo sessions" />
      {!rules.enabled && (
        <p className="card mb-5 p-4 text-sm">
          Demos are switched off, so families cannot book one.{' '}
          {owner && (
            <Link className="link" href={`/club/${clubId}/settings#rules`}>
              Change this in the rules
            </Link>
          )}
        </p>
      )}
      <Section title="Booked">
        {coming.length === 0 ? <Empty>Nobody yet.</Empty> : <ul className="divide-y divide-[var(--border)]">{coming.map(row)}</ul>}
      </Section>
      {done.length > 0 && (
        <Section title="Last 30 days">
          <ul className="divide-y divide-[var(--border)]">{done.map(row)}</ul>
        </Section>
      )}
      {owner && (
        <Section title="Times families can book">
          {slots.length === 0 && <Empty>None yet.</Empty>}
          <ul className="divide-y divide-[var(--border)]">
            {slots.map((slot) => (
              <li key={slot.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                <span>
                  {showDateTime(slot.startsAt)} to {showTime(slot.endsAt)} · {slot.centre.name}
                </span>
                <span className="muted">
                  {slot.bookedCount} of {plural(slot.capacity, 'place')} taken
                </span>
                {slot.bookedCount === 0 && (
                  <ActionForm action={dropDemo.bind(null, clubId, slot.id)} submit="Remove" button="btn btn-danger btn-small" />
                )}
              </li>
            ))}
          </ul>
          <div className="mt-4">
            {centres.length === 0 ? (
              <Empty>Add a ground first.</Empty>
            ) : (
              <Fold label="Add times" open={slots.length === 0}>
                <ActionForm action={addDemos.bind(null, clubId)} submit="Add">
                  <Grid cols={3}>
                    <Field name="day" label="Day" type="date" min={istDay()} required />
                    <Field name="from" label="From" type="time" value="17:00" required />
                    <Field name="to" label="To" type="time" value="18:00" required />
                    <Field name="capacity" label="Players" type="number" min={1} value={5} required />
                    <Field name="weeks" label="Repeat for how many weeks" type="number" min={1} max={12} value={4} required />
                    <Select name="centreId" label="Ground" options={centres.map((c) => ({ value: c.id, label: c.name }))} />
                  </Grid>
                </ActionForm>
              </Fold>
            )}
          </div>
        </Section>
      )}
    </>
  );
}
