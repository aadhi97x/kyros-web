import Link from 'next/link';

const WORK = [
  ['Fees', 'Monthly, by term, in instalments or per session. Families pay by UPI or cash, you confirm, and the receipt and reminder are sent for you.'],
  ['Attendance', 'Mark a whole batch in seconds at the ground, even without signal. Parents know straight away.'],
  ['Timetable', 'Set the training days once. Move or call off a session and every family hears about it.'],
  ['Joining', 'Demo sessions, trials, waitlists and approvals, in the order your club wants them.'],
  ['Player reports', 'Ratings and notes from the coach, sent to the parent when they are ready.'],
  ['Messages', 'A group for each batch that looks after itself, so nobody collects phone numbers.'],
] as const;

export default function HomePage() {
  return (
    <>
      <section className="relative overflow-hidden bg-[var(--color-pitch-900)] text-white">
        <PitchLines />
        <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-5 py-16 sm:py-24 lg:grid-cols-[1.2fr_1fr]">
          <div>
            <h1 className="display text-5xl sm:text-6xl">Your whole football club, in order.</h1>
            <p className="mt-6 max-w-lg text-lg text-white/80">
              Batches, attendance, fees and messages in one place. Coaches work from the ground and parents follow
              along from their phone.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/signup?for=club" className="btn bg-white text-[var(--color-pitch-900)]">
                Set up your club
              </Link>
              <Link href="/clubs" className="btn border-white/30 bg-transparent">
                Find a club near you
              </Link>
            </div>
          </div>
          <Register />
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-5 py-16">
        <h2 className="display max-w-xl text-3xl">The evening paperwork, done by the time you lock up</h2>
        <dl className="mt-10 grid gap-x-12 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
          {WORK.map(([title, body]) => (
            <div key={title} className="border-t-2 border-[var(--color-pitch-500)] pt-4">
              <dt className="text-lg font-bold">{title}</dt>
              <dd className="muted mt-1">{body}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="border-t border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto grid max-w-6xl gap-10 px-5 py-16 md:grid-cols-2">
          <div>
            <h2 className="display text-3xl">Looking for a place to train?</h2>
            <p className="muted mt-3 max-w-md">See clubs by city, with their ages, days and fees.</p>
            <form action="/clubs" className="mt-5 flex max-w-md gap-2">
              <input name="q" aria-label="City or club" placeholder="City or club" className="field mt-0" />
              <button className="btn">Search</button>
            </form>
          </div>
          <div>
            <h2 className="display text-3xl">Want the ground tonight?</h2>
            <p className="muted mt-3 max-w-md">Pick a free hour at a turf and book it. The same hour is never sold twice.</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <Link href="/turfs" className="btn">
                See free slots
              </Link>
              <Link href="/signup?for=turf" className="btn btn-quiet">
                List your turf
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

function PitchLines() {
  return (
    <svg
      viewBox="0 0 800 500"
      preserveAspectRatio="xMidYMid slice"
      className="absolute inset-0 size-full opacity-[0.09]"
      fill="none"
      stroke="#fff"
      strokeWidth="2.5"
      aria-hidden
    >
      <path d="M400 0v500M0 110h110v280H0M800 110H690v280h110M0 190h42v120H0M800 190h-42v120h42" />
      <circle cx="400" cy="250" r="90" />
      <path d="M110 205a62 62 0 0 1 0 90M690 205a62 62 0 0 0 0 90" />
    </svg>
  );
}

/** What a coach sees at the ground. */
function Register() {
  const rows = [
    ['Aarav', 'Present'],
    ['Diya', 'Present'],
    ['Kabir', 'Late'],
    ['Meera', 'Present'],
    ['Rohan', 'Absent'],
  ];
  const tone: Record<string, string> = { Present: 'tag-good', Late: 'tag-warn', Absent: 'tag-bad' };
  return (
    <div className="card w-full max-w-sm justify-self-center p-5 text-[var(--foreground)] shadow-2xl lg:justify-self-end" aria-hidden>
      <div className="flex items-baseline justify-between">
        <strong>Under 12</strong>
        <span className="muted text-sm">4:30 pm</span>
      </div>
      <ul className="mt-3">
        {rows.map(([name, mark]) => (
          <li key={name} className="flex items-center justify-between border-t border-[var(--border)] py-2.5">
            {name}
            <span className={`tag ${tone[mark!]}`}>{mark}</span>
          </li>
        ))}
      </ul>
      <p className="muted mt-2 text-sm">Saved. Parents have been told.</p>
    </div>
  );
}
