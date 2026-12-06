import { config } from '../config';

/** 'YYYY-MM-DD' of an instant in the app time zone. */
export function dateInTz(d: Date, tz = config.tz): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** The single source of "today" for every calculation: DEMO_TODAY ?? today in APP_TZ. */
export function today(): string {
  return config.demoToday ?? dateInTz(new Date());
}

const toUtc = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const addDays = (iso: string, n: number) => fromUtc(toUtc(iso) + n * 86400000);
/** b - a in days */
export const diffDays = (a: string, b: string) => Math.round((toUtc(b) - toUtc(a)) / 86400000);
/** 0 = Sunday … 6 = Saturday */
export const weekday = (iso: string) => new Date(toUtc(iso)).getUTCDay();
/** Monday of the week containing `iso` (weeks start on Monday). */
export const mondayOf = (iso: string) => addDays(iso, -((weekday(iso) + 6) % 7));
export const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && fromUtc(toUtc(s)) === s;
export const maxDate = (a: string, b: string) => (a > b ? a : b);

const WD = ['일', '월', '화', '수', '목', '금', '토'];
export const weekdayLabel = (iso: string) => `${WD[weekday(iso)]} ${Number(iso.slice(8, 10))}`;

/** "12월 1주차": month and week number of the week's Thursday (ISO-style week-of-month). */
export function weekLabel(weekStart: string) {
  const thu = addDays(weekStart, 3);
  const month = Number(thu.slice(5, 7));
  const day = Number(thu.slice(8, 10));
  return `${month}월 ${Math.ceil(day / 7)}주차`;
}

/** ISO 8601 with the app time-zone offset, e.g. 2026-12-06T10:13:00+09:00 */
export function ts(d: Date | null | undefined): string | null {
  if (!d) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: config.tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offMin = Math.round((local - Math.floor(d.getTime() / 1000) * 1000) / 60000);
  const sign = offMin >= 0 ? '+' : '-';
  const abs = Math.abs(offMin);
  const off = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${off}`;
}
