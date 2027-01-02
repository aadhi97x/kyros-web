import { ActionForm } from '@/components/form';
import { Field, PageTitle, Section, Select } from '@/components/ui';
import { DOCUMENTS } from '@/domain/consent/in-person';
import { clubPage } from '@/lib/pages';
import { confirmId, findIdCheck } from '../../actions';

export const metadata = { title: 'ID check' };

export default async function IdCheckPage({ params }: { params: Promise<{ clubId: string }> }) {
  const { clubId } = await clubPage(params, false);
  return (
    <>
      <PageTitle title="Check a parent’s ID" />
      <Section
        title="1. Find the parent"
        note="Before a child can join, the law asks that a parent’s agreement is verified. The parent has a code in the app, under the child’s consent."
      >
        <ActionForm action={findIdCheck.bind(null, clubId)} submit="Look up">
          <Field name="code" label="Code on the parent’s phone" required autoComplete="off" />
        </ActionForm>
      </Section>
      <Section title="2. Look at the ID" note="The name on it must be the parent’s. Do not take a photo or write down the number.">
        <ActionForm action={confirmId.bind(null, clubId)} submit="The ID matches" clears>
          <Field name="code" label="The same code" required autoComplete="off" />
          <Select name="documentType" label="What did you see?" options={DOCUMENTS.map((value) => ({ value, label: value }))} />
        </ActionForm>
      </Section>
    </>
  );
}
