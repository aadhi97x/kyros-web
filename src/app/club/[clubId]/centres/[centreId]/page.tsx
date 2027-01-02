import { notFound } from 'next/navigation';
import { ActionForm, PlaceField } from '@/components/form';
import { Field, Grid, PageTitle, Section, Select } from '@/components/ui';
import { prisma } from '@/lib/db';
import { clubPage } from '@/lib/pages';
import { closeCentre, saveCentre } from '../../../actions';

export const metadata = { title: 'Ground' };

export default async function CentrePage({ params }: { params: Promise<{ clubId: string; centreId: string }> }) {
  const { actor, clubId } = await clubPage(params);
  const { centreId } = await params;
  const isNew = centreId === 'new';
  const centre = isNew ? null : await prisma.centre.findFirst({ where: { id: centreId, clubId } });
  if (!isNew && !centre) notFound();
  const venues = await prisma.venue.findMany({
    where: { OR: [{ id: { in: actor.venueIds } }, { id: centre?.venueId ?? '' }] },
    select: { id: true, name: true },
  });
  return (
    <>
      <PageTitle title={centre?.name ?? 'New ground'} back={{ href: `/club/${clubId}/centres`, label: 'Grounds' }} />
      <Section title="Details">
        <ActionForm action={saveCentre.bind(null, clubId, centre?.id ?? null)} submit={isNew ? 'Add ground' : 'Save'}>
          <Field name="name" label="Name" value={centre?.name} required />
          <Field name="address" label="Address" value={centre?.address} required />
          <Grid cols={3}>
            <Field name="city" label="City" value={centre?.city} required />
            <Field name="state" label="State" value={centre?.state} />
            <Field name="pincode" label="PIN code" value={centre?.pincode} />
          </Grid>
          <PlaceField latitude={centre?.latitude} longitude={centre?.longitude} />
          <Grid>
            <Field
              name="geofenceRadiusM"
              label="Coaches check in within, metres"
              type="number"
              min={30}
              max={2000}
              value={centre?.geofenceRadiusM ?? 150}
              required
            />
            <Field name="amenities" label="What is there" value={centre?.amenities.join(', ')} hint="Separate with commas, such as: parking, changing room" />
          </Grid>
          {venues.length > 0 && (
            <Select
              name="venueId"
              label="Same place as your turf"
              value={centre?.venueId}
              options={[{ value: '', label: 'No' }, ...venues.map((venue) => ({ value: venue.id, label: venue.name }))]}
              hint="Training times are then closed for turf bookings."
            />
          )}
        </ActionForm>
      </Section>
      {centre && (
        <ActionForm
          action={closeCentre.bind(null, clubId, centre.id)}
          submit="Remove this ground"
          confirm={`Remove ${centre.name}?`}
          button="btn btn-danger"
        />
      )}
    </>
  );
}
