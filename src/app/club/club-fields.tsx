import { Field, Grid } from '@/components/ui';

interface Details {
  name: string;
  description: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  registrationNumber: string | null;
  gstin: string | null;
}

export function ClubFields({ club, phone }: { club?: Details; phone?: string }) {
  return (
    <>
      <Field name="name" label="Name of the club" value={club?.name} required maxLength={100} />
      <Field
        name="description"
        label="About the club"
        value={club?.description}
        rows={4}
        placeholder="Who you train, your coaches, what families can expect"
      />
      <Grid>
        <Field name="contactPhone" label="Phone for families" type="tel" value={club?.contactPhone ?? phone} />
        <Field name="contactEmail" label="Email" type="email" value={club?.contactEmail} />
        <Field name="registrationNumber" label="Registration number" value={club?.registrationNumber} hint="Optional. Not shown to families." />
        <Field name="gstin" label="GSTIN" value={club?.gstin} hint="Optional. Printed on receipts." />
      </Grid>
    </>
  );
}
