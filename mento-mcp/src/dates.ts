import { config } from './config.js';

/** 'Today' is always DEMO_TODAY ?? the current date in the workspace time zone (Asia/Seoul). */
export function today(): string {
  if (config.demoToday) return config.demoToday;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: config.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

const toUtc = (d: string) => {
  const [y, m, day] = d.split('-').map(Number);
  return Date.UTC(y, m - 1, day);
};

/** b − a in days. */
export const diffDays = (a: string, b: string) => Math.round((toUtc(b) - toUtc(a)) / 86400000);

export function addDays(d: string, n: number): string {
  return new Date(toUtc(d) + n * 86400000).toISOString().slice(0, 10);
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
export const weekdayKo = (d: string) => WEEKDAYS[new Date(toUtc(d)).getUTCDay()];

/** Monday of the week containing d. */
export function weekStart(d: string): string {
  const dow = new Date(toUtc(d)).getUTCDay();
  return addDays(d, dow === 0 ? -6 : 1 - dow);
}

export const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
