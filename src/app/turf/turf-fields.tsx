import type { Venue } from '@prisma/client';
import { PlaceField } from '@/components/form';
import { Check, Field, Grid, Select } from '@/components/ui';
import { choices, SURFACE_NAMES } from '@/lib/words';

export function TurfFields({ venue }: { venue?: Venue }) {
  return (
    <>
      <Field name="name" label="Name" value={venue?.name} required />
      <Field name="description" label="About the turf" value={venue?.description} rows={3} placeholder="Lights, changing rooms, how to find the gate" />
      <Field name="address" label="Address" value={venue?.address} required />
      <Grid cols={3}>
        <Field name="city" label="City" value={venue?.city} required />
        <Field name="state" label="State" value={venue?.state} />
        <Field name="pincode" label="PIN code" value={venue?.pincode} />
      </Grid>
      <PlaceField latitude={venue?.latitude} longitude={venue?.longitude} />
      <Grid cols={3}>
        <Select name="surface" label="Surface" value={venue?.surface ?? 'ARTIFICIAL_TURF'} options={choices(SURFACE_NAMES)} />
        <Field name="sizeLabel" label="Size" value={venue?.sizeLabel} placeholder="5-a-side" />
        <Field name="rate" label="Rupees an hour" type="number" min={1} step="0.01" value={venue && venue.hourlyRatePaise / 100} required />
        <Select
          name="slotMinutes"
          label="Booked in steps of"
          value={venue?.slotMinutes ?? 60}
          options={[
            { value: 30, label: '30 minutes' },
            { value: 60, label: '1 hour' },
            { value: 90, label: '1½ hours' },
            { value: 120, label: '2 hours' },
          ]}
        />
        <Field
          name="cancellationHours"
          label="Free to cancel until, hours before"
          type="number"
          min={0}
          max={168}
          value={venue?.cancellationHours ?? 24}
          required
        />
        <Field name="amenities" label="What is there" value={venue?.amenities.join(', ')} hint="Separate with commas" />
      </Grid>
      <Grid>
        <Field name="upiId" label="UPI ID people pay to" value={venue?.upiId} placeholder="turf@okaxis" />
        <Field name="upiName" label="Name on that account" value={venue?.upiName} />
      </Grid>
      <Check name="acceptsCash" label="People can pay at the ground" checked={venue?.acceptsCash ?? true} />
      <Check
        name="autoConfirm"
        label="Accept bookings paid at the ground straight away"
        checked={venue?.autoConfirmBookings ?? true}
        hint="Otherwise you accept each one yourself."
      />
    </>
  );
}
