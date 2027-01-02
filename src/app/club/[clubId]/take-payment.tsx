import { ActionForm } from '@/components/form';
import { Field, Fold, Grid, Select } from '@/components/ui';
import { choices, METHODS } from '@/lib/words';
import type { FormResult } from '@/lib/web-action';

const BY_HAND = choices(METHODS).filter(({ value }) => ['CASH', 'UPI', 'BANK_TRANSFER', 'CARD'].includes(value));

/** For money that was handed over or arrived outside the app. */
export function TakePayment({ action }: { action: (form: FormData) => Promise<FormResult> }) {
  return (
    <Fold label="Record payment">
      <ActionForm action={action} submit="It was paid">
        <Grid>
          <Select name="method" label="How" options={BY_HAND} />
          <Field name="reference" label="Reference" hint="Optional" />
        </Grid>
      </ActionForm>
    </Fold>
  );
}
