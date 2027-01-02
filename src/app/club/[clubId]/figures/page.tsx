import { Bars, Empty, PageTitle, Section } from '@/components/ui';
import { clubAnalytics } from '@/domain/club/analytics';
import { formatInr } from '@/domain/money/pricing';
import { prisma } from '@/lib/db';
import { clubPage, pick, type Query } from '@/lib/pages';

export const metadata = { title: 'Figures' };

const percent = (value: number | null) => (value === null ? 'No marks yet' : `${value}%`);
const short = (paise: number) =>
  Math.abs(paise) >= 10_000_000 ? `₹${(paise / 10_000_000).toFixed(1)}L` : formatInr(Math.round(paise / 100) * 100);

export default async function FiguresPage({ params, searchParams }: { params: Promise<{ clubId: string }>; searchParams: Query }) {
  const { actor, clubId } = await clubPage(params);
  const asked = pick(await searchParams, 'ground');
  const centres = await prisma.centre.findMany({ where: { clubId, isActive: true }, select: { id: true, name: true } });
  const centreId = centres.find((centre) => centre.id === asked)?.id;
  const figures = await clubAnalytics(actor, clubId, centreId);
  const { months } = figures;
  return (
    <>
      <PageTitle title="Figures">
        {centres.length > 1 && (
          <form className="flex gap-2">
            <select name="ground" aria-label="Ground" defaultValue={centreId} className="field mt-0 w-auto">
              <option value="">Every ground</option>
              {centres.map((centre) => (
                <option key={centre.id} value={centre.id}>
                  {centre.name}
                </option>
              ))}
            </select>
            <button className="btn btn-quiet">Show</button>
          </form>
        )}
      </PageTitle>
      <div className="mb-5 grid gap-5 md:grid-cols-2">
        <div className="card p-5">
          <Bars title="Received" rows={months.map((m) => ({ label: m.label, value: m.revenuePaise }))} show={short} />
        </div>
        <div className="card p-5">
          <Bars title="Members at the end of the month" rows={months.map((m) => ({ label: m.label, value: m.members }))} show={String} />
        </div>
      </div>
      <Section title="Month by month">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Month</th>
                <th>Received</th>
                <th>Members</th>
                <th>Joined</th>
                <th>Left</th>
                <th>Stayed</th>
              </tr>
            </thead>
            <tbody>
              {months.map((month) => (
                <tr key={month.label}>
                  <td>{month.label}</td>
                  <td>{formatInr(month.revenuePaise)}</td>
                  <td>{month.members}</td>
                  <td>{month.joined}</td>
                  <td>{month.left}</td>
                  <td>{month.keptPercent === null ? 'n/a' : `${month.keptPercent}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title="Batches" note={`Attendance over the last three months: ${percent(figures.attendancePercent)}.`}>
        {figures.batches.length === 0 ? (
          <Empty>No batches yet.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Batch</th>
                  <th>Filled</th>
                  <th>Attendance</th>
                </tr>
              </thead>
              <tbody>
                {figures.batches.map((batch) => (
                  <tr key={batch.id}>
                    <td>{batch.name}</td>
                    <td>
                      {batch.activeCount} of {batch.capacity}
                    </td>
                    <td>{percent(batch.attendancePercent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section title="Coaches" note="The last three months.">
        {figures.coaches.length === 0 ? (
          <Empty>No coaches yet.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Coach</th>
                  <th>Check-ins</th>
                  <th>Late</th>
                  <th>Away from the ground</th>
                  <th>Attendance of their batches</th>
                </tr>
              </thead>
              <tbody>
                {figures.coaches.map((coach) => (
                  <tr key={coach.id}>
                    <td>{coach.name}</td>
                    <td>{coach.checkIns}</td>
                    <td>
                      {coach.lateCount}
                      {coach.lateCount > 0 && ` (${coach.averageLate} min on average)`}
                    </td>
                    <td>{coach.flagged}</td>
                    <td>{percent(coach.attendancePercent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section title="Demos">
        <p>
          {figures.demosAttended === 0
            ? 'No demos in the last three months.'
            : `${figures.demosJoined} of the ${figures.demosAttended} players who came to a demo have joined.`}
        </p>
      </Section>
    </>
  );
}
