import { ActionForm, CopyButton, PictureField } from '@/components/form';
import { Check, Field, Grid, PageTitle, Section, Select, Tag } from '@/components/ui';
import { parseClubConfigSafe } from '@/domain/config/engine';
import { siteUrl } from '@/domain/account/service';
import { prisma } from '@/lib/db';
import { fileUrl } from '@/lib/files';
import { minuteToClock } from '@/lib/ist';
import { clubPage } from '@/lib/pages';
import { choices, PAUSE_REASONS } from '@/lib/words';
import { ClubFields } from '../../club-fields';
import { saveClub, savePayee, saveRules, setListed } from '../../actions';

export const metadata = { title: 'Club and rules' };

export default async function SettingsPage({ params }: { params: Promise<{ clubId: string }> }) {
  const { clubId } = await clubPage(params);
  const club = await prisma.club.findUniqueOrThrow({ where: { id: clubId } });
  const { config } = parseClubConfigSafe(club.config);
  const live = club.status === 'PUBLISHED';
  const num = (name: string, label: string, value: number, more: { min?: number; max?: number; hint?: string } = {}) => (
    <Field name={name} label={label} type="number" value={value} min={more.min ?? 0} max={more.max} hint={more.hint} required />
  );
  return (
    <>
      <PageTitle title="Club and rules" />
      <Section title="Club" action={<Tag tone={live ? 'good' : 'warn'}>{live ? 'Live' : club.status === 'SUSPENDED' ? 'Suspended by Kyros' : 'Hidden'}</Tag>}>
        <ActionForm action={saveClub.bind(null, clubId)}>
          <PictureField name="logo" label="Logo" current={fileUrl(club.logoUrl)} />
          <ClubFields club={club} />
        </ActionForm>
        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-4">
          {live && (
            <>
              <a className="link" href={`/clubs/${club.slug}`} target="_blank">
                See your public page
              </a>
              <CopyButton text={siteUrl(`/clubs/${club.slug}`)} />
            </>
          )}
          {club.status !== 'SUSPENDED' && (
            <ActionForm
              action={setListed.bind(null, clubId, !live)}
              submit={live ? 'Hide from new families' : 'Put the club live'}
              button={live ? 'btn btn-danger btn-small' : 'btn btn-small'}
            />
          )}
        </div>
      </Section>

      <Section id="paid" title="Getting paid" note="Families pay straight into your account and you confirm what arrived.">
        <ActionForm action={savePayee.bind(null, clubId)}>
          <Grid>
            <Field name="upiId" label="UPI ID" value={club.upiId} placeholder="club@okhdfcbank" />
            <Field name="upiName" label="Name on that account" value={club.upiName} />
          </Grid>
          <Check name="acceptsCash" label="We also take cash" checked={club.acceptsCash} />
        </ActionForm>
      </Section>

      <Section id="rules" title="Rules" note="The app follows these for every family. Changes apply from now on.">
        <ActionForm action={saveRules.bind(null, clubId)} submit="Save rules" className="space-y-8">
          <Group title="Demo sessions">
            <Check name="demo" label="Offer demo sessions" checked={config.demo.enabled} />
            <Check name="demoRequired" label="A demo is needed before joining" checked={config.demo.requiredBeforeEnrollment} />
            <Grid>
              <Field name="demoFee" label="Fee in rupees" type="number" min={0} value={config.demo.feePaise / 100} hint="0 for free" />
              {num('demoNotice', 'Book at least this many hours before', config.demo.minNoticeHours, { max: 168 })}
            </Grid>
          </Group>

          <Group title="Joining">
            <Select
              name="batchAssignment"
              label="Who picks the batch?"
              value={config.enrollment.batchAssignment}
              options={[
                { value: 'MEMBER_SELF_SELECT', label: 'The family' },
                { value: 'COACH_ASSIGNED', label: 'The club' },
              ]}
            />
            <Check name="approval" label="I approve each player before they pay" checked={config.enrollment.approval === 'REQUIRED'} />
            <Check name="trial" label="Players can try a class first" checked={config.enrollment.trialClassEnabled} />
            {num('trialCount', 'Classes they can try', config.enrollment.trialClassCount, { min: 1, max: 10 })}
            <Check name="waitlist" label="Keep a waitlist when a batch is full" checked={config.enrollment.waitlistEnabled} />
            {num('waitlistSize', 'Longest waitlist', config.enrollment.waitlistMaxSize, { max: 500, hint: '0 for no limit' })}
            <Check name="ageBand" label="Only players of the batch’s age" checked={config.enrollment.enforceAgeBand} />
            {num('ageTolerance', 'Years outside the age that are still fine', config.enrollment.ageBandToleranceYears, { max: 3 })}
          </Group>

          <Group title="Instalments">
            <Check name="partPayment" label="Allow instalments" checked={config.payments.partPaymentAllowed} hint="Also switch it on for each package." />
            <Grid>
              {num('splits', 'How many', config.payments.partPaymentSplits, { min: 2, max: 12 })}
              {num('gapDays', 'Days between them', config.payments.partPaymentGapDays, { min: 1, max: 180 })}
              {num('upfront', 'First one, percent of the fee', config.payments.partPaymentUpfrontBps / 100, { max: 99 })}
              {num('graceDays', 'Days late before it counts as overdue', config.payments.instalmentGraceDays, { max: 30 })}
            </Grid>
          </Group>

          <Group title="Pausing">
            <Check name="pause" label="Members can pause" checked={config.pause.allowed} />
            <Grid>
              {num('pauseMin', 'Shortest pause, days', config.pause.minDays, { min: 1, max: 90 })}
              {num('pauseMax', 'Most days in a year', config.pause.maxDaysPerYear, { max: 365 })}
              {num('pauseNotice', 'Days of notice', config.pause.noticeDays, { max: 60 })}
              {num('pauseProof', 'Doctor’s note needed above, days', config.pause.proofRequiredAboveDays, { max: 365 })}
            </Grid>
            <fieldset>
              <legend className="label mb-2">Reasons you accept</legend>
              <div className="flex flex-wrap gap-5">
                {choices(PAUSE_REASONS).map((reason) => (
                  <Check key={reason.value} name={reason.value} label={reason.label} checked={config.pause.acceptedReasons.includes(reason.value as 'INJURY')} />
                ))}
              </div>
            </fieldset>
          </Group>

          <Group title="Leaving and refunds">
            <Grid>
              {num('cancelNotice', 'Days of notice to leave', config.refunds.cancellationNoticeDays, { max: 180 })}
              {num('cancelRefund', 'Unused fee given back, percent', config.refunds.cancellationRefundBps / 100, { max: 100 })}
            </Grid>
            <Select
              name="carryover"
              label="Days lost to a pause"
              value={config.refunds.carryover}
              options={[
                { value: 'CARRYOVER_CREDIT', label: 'Become credit for the next payment' },
                { value: 'ADJUST_NEXT_MONTH', label: 'Come off the next month' },
                { value: 'NEITHER', label: 'Are not given back' },
              ]}
            />
            <Check name="neverAttended" label="Refund a player who never came" checked={config.refunds.refundIfNeverAttended} />
            {num('neverAttendedDays', 'If they ask within, days', config.refunds.neverAttendedWindowDays, { max: 90 })}
          </Group>

          <Group title="Attendance">
            <Grid>
              {num('lateMinutes', 'Late after, minutes', config.attendance.lateThresholdMinutes, { max: 120 })}
              {num('editHours', 'Coaches can correct it for, hours', config.attendance.editWindowHours, { max: 168 })}
              {num('misses', 'Show players who missed', config.attendance.absenteeFollowUpAfterMisses, { min: 1, max: 20, hint: 'sessions' })}
              {num('lookback', 'within the last', config.attendance.absenteeLookbackDays, { min: 7, max: 180, hint: 'days' })}
            </Grid>
            <Select
              name="geofence"
              label="When a coach checks in away from the ground"
              value={config.attendance.geofenceEnforcement}
              options={[
                { value: 'FLAG_FOR_REVIEW', label: 'Accept it and show me' },
                { value: 'REJECT', label: 'Refuse it' },
                { value: 'OFF', label: 'Do not check the place' },
              ]}
            />
          </Group>

          <Group title="Messages">
            <Check name="batchChat" label="A group for each batch" checked={config.communication.chatEnabled && config.communication.batchChatEnabled} />
            <Check name="directChat" label="Families can write to the club directly" checked={config.communication.chatEnabled && config.communication.directChatEnabled} />
            <Grid>
              <Field name="postFrom" label="Families can write from" type="time" value={minuteToClock(config.communication.memberPostingHours.startMinute)} />
              <Field name="postTo" label="until" type="time" value={minuteToClock(config.communication.memberPostingHours.endMinute)} />
            </Grid>
            <Check name="remindSessions" label="Remind families before training" checked={config.communication.notificationDefaults.sessionReminders} />
            {num('remindHours', 'Hours before', config.communication.notificationDefaults.sessionReminderHoursBefore, { min: 1, max: 72 })}
            <Check name="remindFees" label="Remind families about fees" checked={config.communication.notificationDefaults.paymentReminders} />
          </Group>
        </ActionForm>
      </Section>
    </>
  );
}

const Group = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <fieldset className="space-y-4 border-t border-[var(--border)] pt-4">
    <legend className="float-left mb-3 w-full font-bold">{title}</legend>
    <div className="clear-both space-y-4">{children}</div>
  </fieldset>
);
