import type { Column } from '@/components/form';
import { WEEKDAYS } from '@/lib/ist';

/** The columns of a weekly timetable. */
export const TIMES: Column[] = [
  { key: 'dayOfWeek', label: 'Day', type: 'select', options: [1, 2, 3, 4, 5, 6, 0].map((value) => ({ value, label: WEEKDAYS[value]! })) },
  { key: 'startMinute', label: 'From', type: 'time' },
  { key: 'endMinute', label: 'To', type: 'time' },
];
export const blankTime = { dayOfWeek: 1, startMinute: 17 * 60, endMinute: 18 * 60 + 30 };
