/**
 * Indian time. Clubs, turfs and timetables are all in India, while the server
 * runs in UTC, so nothing here may use the machine's own clock settings.
 */

const OFFSET_MS = 330 * 60_000;
export const DAY_MS = 86_400_000;

/** The calendar day in India, as `2027-01-31`. */
export function istDay(at: Date = new Date()): string {
  return new Date(at.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** The instant of a day and minute-of-day in India. */
export function istTime(day: string, minute = 0): Date {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - OFFSET_MS + minute * 60_000);
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = Sunday. */
export function weekday(day: string): number {
  return new Date(`${day}T00:00:00.000Z`).getUTCDay();
}

export function istMinuteOfDay(at: Date = new Date()): number {
  return Math.floor((at.getTime() + OFFSET_MS) / 60_000) % 1440;
}

/** The same day next month, or the month's last day when it is shorter. */
export function addMonths(at: Date, months: number): Date {
  const shifted = new Date(at.getTime() + OFFSET_MS);
  const day = shifted.getUTCDate();
  shifted.setUTCDate(1);
  shifted.setUTCMonth(shifted.getUTCMonth() + months);
  const last = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0)).getUTCDate();
  shifted.setUTCDate(Math.min(day, last));
  return new Date(shifted.getTime() - OFFSET_MS);
}

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...options });
  return (at: Date | string) => formatter.format(new Date(at));
};

export const showDate = format({ day: 'numeric', month: 'short', year: 'numeric' });
export const showDay = format({ weekday: 'short', day: 'numeric', month: 'short' });
export const showTime = format({ hour: 'numeric', minute: '2-digit' });
export const showDateTime = format({
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});
export const showMonth = format({ month: 'short', year: '2-digit' });

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** `16:30` and back. */
export const minuteToClock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
export const clockToMinute = (clock: string) => {
  const [hours = 0, minutes = 0] = clock.split(':').map(Number);
  return hours * 60 + minutes;
};

export const showMinute = (minute: number) => showTime(istTime('2027-01-01', minute));

/** `Mon, Wed, Fri · 4:00 pm`, one part for each different time. */
export function showSchedule(
  slots: Array<{ dayOfWeek: number; startMinute: number; endMinute: number }>,
): string {
  const byTime = new Map<string, number[]>();
  for (const slot of slots) {
    const time = `${showMinute(slot.startMinute)}–${showMinute(slot.endMinute)}`;
    byTime.set(time, [...(byTime.get(time) ?? []), slot.dayOfWeek]);
  }
  return [...byTime]
    .map(([time, days]) => `${days.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => WEEKDAYS[d]).join(', ')} · ${time}`)
    .join('; ');
}
