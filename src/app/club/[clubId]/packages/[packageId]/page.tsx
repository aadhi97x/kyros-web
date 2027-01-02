import { notFound } from 'next/navigation';
import { ActionForm, Rows } from '@/components/form';
import { Check, Field, Grid, PageTitle, Section, Select } from '@/components/ui';
import { prisma } from '@/lib/db';
import { clubPage } from '@/lib/pages';
import { savePackage, setOnSale } from '../../../actions';

export const metadata = { title: 'Package' };

export default async function PackagePage({ params }: { params: Promise<{ clubId: string; packageId: string }> }) {
  const { clubId } = await clubPage(params);
  const { packageId } = await params;
  const isNew = packageId === 'new';
  const [pkg, batches] = await Promise.all([
    isNew ? null : prisma.package.findFirst({ where: { id: packageId, clubId }, include: { addOns: true } }),
    prisma.batch.findMany({ where: { clubId, isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
  ]);
  if (!isNew && !pkg) notFound();
  const rupees = (paise?: number) => (paise ? paise / 100 : '');
  return (
    <>
      <PageTitle title={pkg?.tierName ?? 'New package'} back={{ href: `/club/${clubId}/packages`, label: 'Fees' }} />
      <Section title="Details">
        <ActionForm action={savePackage.bind(null, clubId, pkg?.id ?? null)} submit={isNew ? 'Create package' : 'Save'}>
          <Field name="tierName" label="Name" value={pkg?.tierName} placeholder="Monthly, 3 days a week" required />
          <Grid>
            <Select
              name="batchId"
              label="For"
              value={pkg?.batchId}
              options={[{ value: '', label: 'Every batch of this kind' }, ...batches.map((b) => ({ value: b.id, label: b.name }))]}
            />
            <Select
              name="billingType"
              label="Paid"
              value={pkg?.billingType}
              options={[
                { value: 'MONTHLY', label: 'Every month' },
                { value: 'TERM', label: 'For a term of several months' },
                { value: 'CREDIT_PACK', label: 'For a number of sessions' },
                { value: 'PER_SESSION', label: 'For each session' },
              ]}
              hint="The last two are for batches where players pay per session."
            />
            <Field name="price" label="Fee in rupees" type="number" min={0} step="0.01" value={rupees(pkg?.pricePaise)} required />
            <Field
              name="registrationFee"
              label="Registration fee in rupees"
              type="number"
              min={0}
              step="0.01"
              value={rupees(pkg?.registrationFeePaise)}
              hint="Once for each player. Leave empty for none."
            />
            <Field name="termMonths" label="Months in the term" type="number" min={1} max={24} value={pkg?.termMonths} hint="Only for a term." />
            <Field
              name="creditSessions"
              label="Sessions in the pack"
              type="number"
              min={1}
              max={200}
              value={pkg?.creditSessions}
              hint="Only for a number of sessions."
            />
          </Grid>
          <Field name="description" label="Description" value={pkg?.description} rows={2} />
          <Field name="inclusions" label="What is included" value={pkg?.inclusions.join(', ')} hint="Separate with commas, such as: jersey, water, match day" />
          <div>
            <p className="label mb-2">Extras, such as a kit</p>
            <Rows
              name="addOns"
              columns={[
                { key: 'name', label: 'Name', type: 'text' },
                { key: 'pricePaise', label: 'Rupees', type: 'rupees' },
                { key: 'mandatory', label: 'Everyone buys it', type: 'check' },
                { key: 'oneTime', label: 'Only once', type: 'check' },
              ]}
              initial={(pkg?.addOns ?? []).map(({ name, pricePaise, mandatory, oneTime }) => ({ name, pricePaise, mandatory, oneTime }))}
              blank={{ name: '', pricePaise: 0, mandatory: false, oneTime: true }}
              add="Add an extra"
            />
          </div>
          <Check
            name="partPaymentAllowed"
            label="Families may pay in instalments"
            checked={pkg?.partPaymentAllowed}
            hint="Your rules say how many and how far apart."
          />
        </ActionForm>
      </Section>
      {pkg && (
        <ActionForm
          action={setOnSale.bind(null, clubId, pkg.id, !pkg.isActive)}
          submit={pkg.isActive ? 'Take off sale' : 'Put back on sale'}
          button={pkg.isActive ? 'btn btn-danger' : 'btn'}
        />
      )}
    </>
  );
}
