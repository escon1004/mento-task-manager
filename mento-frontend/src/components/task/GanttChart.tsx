import { Fragment, useMemo, useState } from 'react';
import type { Task } from '../../api/types';
import { TODAY } from '../../api/mockData';
import { dayDiff, delayDays, progressOf, toDate } from '../../lib/format';
import { useApp } from '../../store/AppContext';
import { Avatar } from '../ui';
import './gantt.css';

export const GROUPS: { key: Task['group']; label: string; bar: string; soft: string }[] = [
  { key: 'plan', label: '기획', bar: '#8B5CF6', soft: '#DDD6FE' },
  { key: 'design', label: '디자인', bar: '#EC4899', soft: '#FBCFE8' },
  { key: 'dev', label: '개발', bar: '#0EA5E9', soft: '#BAE6FD' },
  { key: 'qa', label: 'QA', bar: '#10B981', soft: '#A7F3D0' },
];

export interface GanttRange {
  start: string; // ISO, first visible day
  days: number;
}

const ROW = 40;
const GROUP_ROW = 32;

/** Geometry of one task bar in "day units" from range start. */
function geometry(t: Task, range: GanttRange) {
  const s = dayDiff(range.start, t.start);
  const planned = dayDiff(t.start, t.end) + 1;
  const late = delayDays(t);
  const ext = t.delayedEnd ? dayDiff(t.end, t.delayedEnd) : late;
  return { s, planned, ext: Math.max(0, ext), late, pct: progressOf(t) };
}

function Bar({ t, range, dayW, color, soft, onOpen, mobile }: { t: Task; range: GanttRange; dayW: number; color: string; soft: string; onOpen: () => void; mobile?: boolean }) {
  const { s, planned, ext, late, pct } = geometry(t, range);
  const left = s * dayW + 4;
  const width = Math.max(planned * dayW - 8, 8);
  const done = pct >= 100;
  const maxW = range.days * dayW - left;
  return (
    <>
      <button
        type="button"
        className="g-bar"
        style={{ left, width: Math.min(width, maxW), background: done ? color : soft }}
        onClick={onOpen}
        aria-label={`${t.title} ${pct}%`}
        title={`${t.title} · ${pct}%`}
      >
        {!done && <span className="g-fill" style={{ width: `${pct}%`, background: color }} />}
        {!mobile && pct === 0 && <span className="g-inbar">0%</span>}
      </button>
      {ext > 0 && <span className="g-ext" style={{ left: left + width + 4, width: ext * dayW - 4 }} />}
      {!mobile && !(pct === 0) && (
        <span className={`g-pct ${late ? 'late' : ''}`} style={{ left: left + width + (ext > 0 ? ext * dayW + 6 : 6) }}>
          {pct}%{late ? ` · D+${late}` : ''}
        </span>
      )}
      {t.milestoneAfter && <span className="g-milestone" style={{ left: dayDiff(range.start, t.milestoneAfter) * dayW + dayW / 2 - 7 }} title="마일스톤 (릴리즈)" />}
    </>
  );
}

function DayHeader({ range, dayW }: { range: GanttRange; dayW: number }) {
  const today = dayDiff(range.start, TODAY);
  return (
    <>
      {Array.from({ length: range.days }, (_, i) => {
        const d = toDate(range.start);
        d.setDate(d.getDate() + i);
        return (
          <span key={i} className={`g-day ${i === today ? 'today' : ''}`} style={{ width: dayW }}>
            <span>{d.getDate()}</span>
          </span>
        );
      })}
    </>
  );
}

function Grid({ range, dayW }: { range: GanttRange; dayW: number }) {
  return (
    <div className="g-grid" aria-hidden="true">
      {Array.from({ length: range.days }, (_, i) => {
        const d = toDate(range.start);
        d.setDate(d.getDate() + i);
        const we = d.getDay() === 0 || d.getDay() === 6;
        return <span key={i} className={`g-col ${we ? 'weekend' : ''}`} style={{ left: i * dayW, width: dayW }} />;
      })}
    </div>
  );
}

export function GanttChart({ tasks, range, dayW, onOpen }: { tasks: Task[]; range: GanttRange; dayW: number; onOpen: (t: Task) => void }) {
  const { userById } = useApp();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const todayX = dayDiff(range.start, TODAY) * dayW + dayW / 2;
  const width = range.days * dayW;

  // rows with y offsets so dependency arrows can be drawn
  const layout = useMemo(() => {
    let y = 0;
    const rows: ({ kind: 'group'; g: (typeof GROUPS)[number]; y: number } | { kind: 'task'; t: Task; g: (typeof GROUPS)[number]; y: number })[] = [];
    for (const g of GROUPS) {
      const ts = tasks.filter((t) => t.group === g.key);
      if (!ts.length) continue;
      rows.push({ kind: 'group', g, y });
      y += GROUP_ROW;
      if (collapsed[g.key]) continue;
      for (const t of ts) {
        rows.push({ kind: 'task', t, g, y });
        y += ROW;
      }
    }
    return { rows, height: y };
  }, [tasks, collapsed]);

  const yOf = (id: string) => {
    const r = layout.rows.find((x) => x.kind === 'task' && x.t.id === id);
    return r ? r.y + ROW / 2 : null;
  };

  const weeks = [];
  for (let i = 0; i < range.days; i += 7) weeks.push({ i, n: Math.min(7, range.days - i) });

  return (
    <div className="gantt">
      <div className="g-scroll">
        <div className="g-inner" style={{ minWidth: 220 + width }}>
          <div className="g-head">
            <div className="g-left g-head-left">
              <span />
            </div>
            <div className="g-weeks" style={{ width }}>
              {weeks.map((w) => (
                <span key={w.i} style={{ width: w.n * dayW }}>
                  12월 {w.i / 7 + 1}주
                </span>
              ))}
            </div>
          </div>
          <div className="g-head g-head2">
            <div className="g-left">
              <span>Task</span>
              <span>담당</span>
            </div>
            <div className="g-days" style={{ width }}>
              <DayHeader range={range} dayW={dayW} />
            </div>
          </div>

          <div className="g-body">
            <div className="g-left-col">
              {layout.rows.map((r) =>
                r.kind === 'group' ? (
                  <button key={r.g.key} type="button" className="g-group" style={{ height: GROUP_ROW }} onClick={() => setCollapsed((c) => ({ ...c, [r.g.key]: !c[r.g.key] }))} aria-expanded={!collapsed[r.g.key]}>
                    <span className={`g-tri ${collapsed[r.g.key] ? 'closed' : ''}`}>▾</span> {r.g.label}
                  </button>
                ) : (
                  <div key={r.t.id} className={`g-task ${delayDays(r.t) ? 'late' : ''}`} style={{ height: ROW }}>
                    <button type="button" className="g-task-name" onClick={() => onOpen(r.t)}>
                      {r.t.title}
                    </button>
                    <Avatar user={userById(r.t.assigneeId)} size={18} />
                  </div>
                ),
              )}
            </div>
            <div className="g-canvas" style={{ width, height: layout.height }}>
              <Grid range={range} dayW={dayW} />
              {layout.rows.map((r) =>
                r.kind === 'group' ? (
                  <div key={r.g.key} className="g-group-band" style={{ top: r.y, height: GROUP_ROW }} />
                ) : (
                  <div key={r.t.id} className="g-row" style={{ top: r.y, height: ROW }}>
                    <Bar t={r.t} range={range} dayW={dayW} color={r.g.bar} soft={r.g.soft} onOpen={() => onOpen(r.t)} />
                  </div>
                ),
              )}
              <svg className="g-deps" width={width} height={layout.height} aria-hidden="true">
                {tasks.flatMap((t) =>
                  (t.dependsOn ?? []).map((dep) => {
                    const from = tasks.find((x) => x.id === dep);
                    const y1 = yOf(dep);
                    const y2 = yOf(t.id);
                    if (!from || y1 == null || y2 == null) return null;
                    const x1 = (dayDiff(range.start, from.end) + 1) * dayW - 4;
                    const x2 = dayDiff(range.start, t.start) * dayW + 4;
                    return (
                      <path key={`${dep}-${t.id}`} d={`M${x1} ${y1} H${x1 + 4} V${y2} H${x2}`} fill="none" stroke="#9CA3AF" strokeWidth="1.2" markerEnd="url(#arrow)" />
                    );
                  }),
                )}
                <defs>
                  <marker id="arrow" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0 0 L6 3 L0 6 z" fill="#9CA3AF" />
                  </marker>
                </defs>
              </svg>
              {todayX >= 0 && todayX <= width && <span className="g-today" style={{ left: todayX }} />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Mobile: no left column; task name above each bar. */
export function MobileGantt({ tasks, range, dayW, onOpen }: { tasks: Task[]; range: GanttRange; dayW: number; onOpen: (t: Task) => void }) {
  const { userById } = useApp();
  const width = range.days * dayW;
  const todayX = dayDiff(range.start, TODAY) * dayW + dayW / 2;
  const ordered = GROUPS.flatMap((g) => tasks.filter((t) => t.group === g.key).map((t) => ({ t, g })));
  const MROW = 46;
  return (
    <div className="m-gantt">
      <div className="g-scroll">
        <div style={{ width, minWidth: '100%' }} className="m-g-inner">
          <div className="g-days m-g-days" style={{ width }}>
            <DayHeader range={range} dayW={dayW} />
          </div>
          <div className="g-canvas" style={{ width, height: ordered.length * MROW + 8 }}>
            <Grid range={range} dayW={dayW} />
            {ordered.map(({ t, g }, i) => {
              const { s, late } = geometry(t, range);
              // keep the label inside the chart: right-align when the bar sits near the right edge
              const leftPx = Math.max(0, s * dayW);
              const alignRight = leftPx > width * 0.55;
              const name = `${t.title}${late ? ` · D+${late}` : alignRight ? '' : ` · ${userById(t.assigneeId)?.name ?? ''}`}`;
              return (
                <Fragment key={t.id}>
                  <div className="m-g-row" style={{ top: i * MROW + 6, height: MROW }}>
                    <span
                      className={`m-g-label ${late ? 'late' : ''}`}
                      style={alignRight ? { right: Math.max(0, width - (s + dayDiff(t.start, t.end) + 1) * dayW) } : { left: leftPx + 2 }}
                    >
                      {name}
                    </span>
                    <div className="m-g-barline">
                      <Bar t={t} range={range} dayW={dayW} color={g.bar} soft={g.soft} onOpen={() => onOpen(t)} mobile />
                    </div>
                  </div>
                </Fragment>
              );
            })}
            {todayX >= 0 && todayX <= width && <span className="g-today" style={{ left: todayX }} />}
          </div>
        </div>
      </div>
    </div>
  );
}
