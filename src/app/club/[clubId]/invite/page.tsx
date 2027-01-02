import { ActionForm } from '@/components/form';
import { Field, PageTitle, Section, Select } from '@/components/ui';
import { prisma } from '@/lib/db';
import { clubPage } from '@/lib/pages';
import { invite } from '../../actions';

export const metadata = { title: 'Invite families' };

export default async function InvitePage({ params }: { params: Promise<{ clubId: string }> }) {
  const { clubId } = await clubPage(params);
  const batches = await prisma.batch.findMany({
    where: { clubId, isActive: true },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  });
  return (
    <>
      <PageTitle title="Invite families" back={{ href: `/club/${clubId}/members`, label: 'Members' }} />
      <Section
        title="Who should join?"
        note="Paste your list, one parent a line with a mobile number. You get a personal link for each to send on WhatsApp. Parents add their child and agree to what the club keeps themselves."
      >
        <ActionForm action={invite.bind(null, clubId)} submit="Make the links" clears>
          <Field name="people" label="Parents" rows={8} placeholder={'Priya Nair 98470 12345\nRahul Menon 98950 54321'} required />
          <Select
            name="batchId"
            label="Batch they are in"
            options={[{ value: '', label: 'Let them choose' }, ...batches.map((batch) => ({ value: batch.id, label: batch.name }))]}
          />
        </ActionForm>
      </Section>
    </>
  );
}
