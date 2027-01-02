import Link from 'next/link';
import { ActionForm } from '@/components/form';
import { Contact, Empty, Field, Fold, PageTitle, Section, Select, Tag } from '@/components/ui';
import { joiningQueue } from '@/domain/club/people';
import { formatInr } from '@/domain/money/pricing';
import { ageInYearsOn } from '@/domain/player/age';
import { showDate, showDateTime } from '@/lib/ist';
import { clubPage } from '@/lib/pages';
import { decide, dropFromWaitlist, dropInvite, offerPlace, place } from '../../actions';
import { batchAndPackage } from '../choices';

export const metadata = { title: 'Joining' };

interface Person {
  id: string;
  fullName: string;
  dateOfBirth: Date;
  account: { name: string; phone: string };
}

export default async function JoiningPage({ params }: { params: Promise<{ clubId: string }> }) {
  const { actor, clubId } = await clubPage(params);
  const [queue, options] = await Promise.all([joiningQueue(actor, clubId), batchAndPackage(clubId)]);
  const who = (player: Person) => (
    <div>
      <Link className="link" href={`/club/${clubId}/members/${player.id}`}>
        {player.fullName}
      </Link>
      <span className="muted">, {ageInYearsOn(player.dateOfBirth)} years</span>
      <div className="text-sm">
        <Contact name={player.account.name} phone={player.account.phone} />
      </div>
    </div>
  );
  return (
    <>
      <PageTitle title="Joining">
        <Link className="btn" href={`/club/${clubId}/invite`}>
          Invite families
        </Link>
      </PageTitle>

      <Section title="Waiting for your approval">
        {queue.approvals.length === 0 && <Empty>Nobody.</Empty>}
        <ul className="divide-y divide-[var(--border)]">
          {queue.approvals.map((row) => (
            <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
              {who(row.playerProfile)}
              <p className="text-sm">
                {row.batch.name}
                <span className="muted block">
                  {row.package.tierName}, {formatInr(row.package.pricePaise)}
                </span>
              </p>
              <div className="flex items-start gap-2">
                <ActionForm action={decide.bind(null, row.id, true)} submit="Approve" button="btn btn-small" />
                <Fold label="Decline" danger>
                  <ActionForm action={decide.bind(null, row.id, false)} submit="Decline">
                    <Field name="reason" label="Reason" hint="The family sees this." />
                  </ActionForm>
                </Fold>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Asked for a batch" note="Choose where each player fits. The family is told and can finish joining.">
        {queue.placements.length === 0 && <Empty>Nobody.</Empty>}
        <ul className="divide-y divide-[var(--border)]">
          {queue.placements.map((row) => (
            <li key={row.id} className="grid gap-3 py-3 sm:grid-cols-2">
              <div>
                {who(row.playerProfile)}
                {row.note && <p className="mt-1 text-sm">“{row.note}”</p>}
              </div>
              <ActionForm action={place.bind(null, row.id)} submit="Offer this batch" className="space-y-2" button="btn btn-small">
                <Select name="choice" label="Batch and package" options={options} />
              </ActionForm>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Waitlist" note="When a place opens, the first in line is offered it automatically. You can also offer one yourself.">
        {queue.waitlist.length === 0 && <Empty>Nobody.</Empty>}
        <ul className="divide-y divide-[var(--border)]">
          {queue.waitlist.map((row) => (
            <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
              {who(row.playerProfile)}
              <p className="text-sm">
                {row.batch.name}
                <span className="muted block">since {showDate(row.createdAt)}</span>
              </p>
              <div className="flex items-start gap-2">
                <ActionForm action={offerPlace.bind(null, clubId, row.id)} submit="Offer a place" button="btn btn-small" />
                <ActionForm
                  action={dropFromWaitlist.bind(null, row.id)}
                  submit="Remove"
                  confirm={`Take ${row.playerProfile.fullName} off the waitlist?`}
                  button="btn btn-danger btn-small"
                />
              </div>
            </li>
          ))}
        </ul>
      </Section>

      {queue.trials.length > 0 && (
        <Section title="Trying a class">
          <ul className="divide-y divide-[var(--border)]">
            {queue.trials.map((row) => (
              <li key={row.id} className="flex flex-wrap justify-between gap-3 py-3">
                {who(row.playerProfile)}
                <p className="text-sm">
                  {row.batch.name}
                  <span className="muted block">{showDateTime(row.session.startsAt)}</span>
                </p>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {queue.invites.length > 0 && (
        <Section title="Invited, not joined yet">
          <ul className="divide-y divide-[var(--border)]">
            {queue.invites.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <Contact name={row.name} phone={row.phone} />
                {row.expiresAt < new Date() ? <Tag tone="bad">Link ran out</Tag> : <Tag>until {showDate(row.expiresAt)}</Tag>}
                <ActionForm action={dropInvite.bind(null, clubId, row.id)} submit="Cancel" button="btn btn-danger btn-small" />
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}
