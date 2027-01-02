import { ActionForm, PictureField, Rows } from '@/components/form';
import { PageTitle, Section, Tag } from '@/components/ui';
import { fileUrl } from '@/lib/files';
import { pick, venuePage, type Query } from '@/lib/pages';
import { TIMES } from '@/components/times';
import { addPhoto, dropPhoto, saveHours, saveTurf, setListed } from '../../actions';
import { TurfFields } from '../../turf-fields';

export const metadata = { title: 'Turf and hours' };

export default async function TurfSettingsPage({ params, searchParams }: { params: Promise<{ venueId: string }>; searchParams: Query }) {
  const { venueId, venue } = await venuePage(params);
  const live = venue.status === 'PUBLISHED';
  return (
    <>
      <PageTitle title="Turf and hours" />
      <Section
        title={live ? 'People can book' : 'Not open for booking'}
        action={<Tag tone={live ? 'good' : 'warn'}>{live ? 'Live' : venue.status === 'SUSPENDED' ? 'Suspended by Kyros' : 'Hidden'}</Tag>}
        note={
          pick(await searchParams, 'new')
            ? 'Your turf is saved. Check the opening hours, add a photo or two, and go live.'
            : undefined
        }
      >
        {venue.status !== 'SUSPENDED' && (
          <ActionForm
            action={setListed.bind(null, venueId, !live)}
            submit={live ? 'Hide from the listing' : 'Go live'}
            button={live ? 'btn btn-danger' : 'btn'}
          />
        )}
      </Section>
      <Section title="Opening hours">
        <ActionForm action={saveHours.bind(null, venueId)}>
          <Rows
            name="hours"
            columns={TIMES}
            initial={venue.availability.map(({ dayOfWeek, startMinute, endMinute }) => ({ dayOfWeek, startMinute, endMinute }))}
            blank={{ dayOfWeek: 1, startMinute: 360, endMinute: 1380 }}
            add="Add a day"
          />
        </ActionForm>
      </Section>
      <Section title="Photos">
        <ul className="mb-4 flex flex-wrap gap-4">
          {venue.photos.map((photo) => (
            <li key={photo} className="space-y-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={fileUrl(photo)} alt="" className="h-28 rounded-lg object-cover" />
              <ActionForm action={dropPhoto.bind(null, venueId, photo)} submit="Remove" button="btn btn-danger btn-small" />
            </li>
          ))}
        </ul>
        <ActionForm action={addPhoto.bind(null, venueId)} submit="Add photo" clears>
          <PictureField name="photo" label="New photo" />
        </ActionForm>
      </Section>
      <Section title="Details">
        <ActionForm action={saveTurf.bind(null, venueId)}>
          <TurfFields venue={venue} />
        </ActionForm>
      </Section>
    </>
  );
}
