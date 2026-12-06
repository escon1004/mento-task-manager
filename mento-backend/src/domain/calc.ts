/**
 * Business calculations live here only (architecture doc "계산 규칙"). Frontend and Agent use the values as sent.
 */
import { config } from '../config';
import { addDays, diffDays, mondayOf, weekday } from '../common/dates';

export interface DelayInput {
  status: string;
  endDate: string;
  expectedEndDate: string | null;
}

/** done ÷ total × 100, rounded. Empty checklist: done → 100, otherwise 0 (decision 2026-12-06). */
export function progressOf(done: number, total: number, status: string): number {
  if (!total) return status === 'done' ? 100 : 0;
  return Math.round((done / total) * 100);
}

/** Spec §0.7: done → 0; expectedEndDate ? expected − end : max(0, today − end). */
export function delayDaysOf(t: DelayInput, today: string): number {
  if (t.status === 'done') return 0;
  if (t.expectedEndDate) return Math.max(0, diffDays(t.endDate, t.expectedEndDate));
  return Math.max(0, diffDays(t.endDate, today));
}

/** Effective end used for overlap and schedule cells. */
export const effectiveEnd = (t: { endDate: string; expectedEndDate: string | null }) => t.expectedEndDate ?? t.endDate;

/** Open (not done) tasks a person owns; ≥ OVERLOAD_THRESHOLD → overloaded (decision: todo + progress + review). */
export const isActiveStatus = (s: string) => s !== 'done';
export const isOverloaded = (activeTaskCount: number) => activeTaskCount >= config.overloadThreshold;

export function weekRange(weekStart: string) {
  return { weekStart, weekEnd: addDays(weekStart, 6) };
}

/** Dashboard default: the week containing today. */
export const currentWeekStart = (today: string) => mondayOf(today);

/** Team schedule default: this week, or next week when today is Saturday/Sunday (matches the mockup on 2026-12-06). */
export function scheduleWeekStart(today: string) {
  const wd = weekday(today);
  if (wd === 6) return addDays(today, 2);
  if (wd === 0) return addDays(today, 1);
  return mondayOf(today);
}
