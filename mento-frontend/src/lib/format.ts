import type { Task } from '../api/types';
import { TODAY } from '../api/mockData';

export const today = () => new Date(TODAY + 'T00:00:00');
export const toDate = (iso: string) => new Date(iso + 'T00:00:00');
export const dayDiff = (a: string, b: string) => Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86400000);

/** "12.08" */
export const mmdd = (iso: string) => {
  const [, m, d] = iso.split('-');
  return `${m}.${d}`;
};
const WD = ['일', '월', '화', '수', '목', '금', '토'];
export const mmddWd = (iso: string) => `${mmdd(iso)} (${WD[toDate(iso).getDay()]})`;
export const ymd = (iso: string) => iso.replace(/-/g, '.');

/** completed ÷ total checklist items; an empty checklist counts as 100 when done, else 0 (same rule as the server) */
export const progressOf = (t: Pick<Task, 'checklist' | 'status'>) => {
  const total = t.checklist.length;
  if (!total) return t.status === 'done' ? 100 : 0;
  return Math.round((t.checklist.filter((c) => c.done).length / total) * 100);
};
export const checkCount = (t: Pick<Task, 'checklist'>) => `${t.checklist.filter((c) => c.done).length}/${t.checklist.length}`;

/** Days past the planned end (0 when on time). */
export const delayDays = (t: Pick<Task, 'end' | 'delayedEnd' | 'status'>) => {
  if (t.status === 'done') return 0;
  if (t.delayedEnd) return Math.max(0, dayDiff(t.end, t.delayedEnd));
  return Math.max(0, dayDiff(t.end, toISO(today())));
};
export const toISO = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const nowTime = () => {
  const d = new Date();
  const h = d.getHours();
  return `${h < 12 ? '오전' : '오후'} ${((h + 11) % 12) + 1}:${String(d.getMinutes()).padStart(2, '0')}`;
};
