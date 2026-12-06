import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import type { CommentHit, TaskSearchResult, User } from '../../api/types';
import { delayDays } from '../../lib/format';
import { useApp } from '../../store/AppContext';
import { Avatar, Icon, StatusBadge, useClickOutside } from '../ui';
import { Highlighted, MatchLine, ModeChip } from './SearchParts';

/** case-insensitive ranges of `term` in `text` */
const hl = (text: string, term: string): [number, number][] => {
  const out: [number, number][] = [];
  const lower = text.toLowerCase();
  const t = term.toLowerCase();
  for (let i = lower.indexOf(t); t && i !== -1; i = lower.indexOf(t, i + t.length)) out.push([i, i + t.length]);
  return out;
};
import './search.css';

type Row = { kind: 'task'; id: string } | { kind: 'comment'; hit: CommentHit } | { kind: 'member'; user: User };

/** Header search: 2+ chars → project task search (Task results first, one match line each), then members. */
export function HeaderSearch() {
  const navigate = useNavigate();
  const { project, members, userById } = useApp();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [res, setRes] = useState<TaskSearchResult | null>(null);
  const [comments, setComments] = useState<CommentHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const seq = useRef(0);
  const ref = useClickOutside<HTMLLabelElement>(open, () => setOpen(false));
  const term = q.trim();
  const enough = term.length >= 2;

  useEffect(() => {
    if (!enough || !project) {
      setRes(null);
      return;
    }
    const my = ++seq.current;
    setLoading(true);
    const t = window.setTimeout(async () => {
      const [r, cs] = await Promise.all([
        api.searchTasks(project.id, { q: term, mode: 'auto', limit: 6 }).catch(() => ({ mode: 'keyword' as const, tookMs: 0, items: [] })),
        api.searchComments(term).catch(() => [] as CommentHit[]),
      ]);
      if (my === seq.current) {
        setRes(r);
        // comments of this project whose task isn't already listed above
        const shown = new Set(r.items.map((i) => i.task.id));
        setComments(cs.filter((c) => c.projectId === project.id && !shown.has(c.taskId)).slice(0, 3));
        setLoading(false);
        setActive(0);
      }
    }, 200);
    return () => window.clearTimeout(t);
  }, [term, enough, project]);

  const lower = term.toLowerCase();
  const people = enough
    ? members
        .map((m) => userById(m.userId))
        .filter((u): u is User => !!u && (u.name.includes(term) || u.email.toLowerCase().includes(lower) || (u.job ?? '').toLowerCase().includes(lower)))
        .slice(0, 3)
    : [];
  const rows: Row[] = [
    ...(res?.items ?? []).map((i) => ({ kind: 'task' as const, id: i.task.id })),
    ...comments.map((c) => ({ kind: 'comment' as const, hit: c })),
    ...people.map((u) => ({ kind: 'member' as const, user: u })),
  ];

  const pick = (r: Row) => {
    setOpen(false);
    setQ('');
    if (r.kind === 'task') navigate(`/kanban/task/${r.id}`);
    else if (r.kind === 'comment') navigate(`/kanban/task/${r.hit.taskId}`);
    else navigate('/members');
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open || !rows.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % rows.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a - 1 + rows.length) % rows.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(rows[Math.min(active, rows.length - 1)]);
    }
  };

  const taskCount = res?.items.length ?? 0;
  return (
    <label className="header-search" ref={ref}>
      <Icon name="search" size={15} />
      <input
        type="search"
        placeholder="Task, 팀원 검색..."
        aria-label="검색"
        aria-expanded={open && enough}
        aria-controls="header-search-results"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKey}
      />
      {open && enough && (
        <div className="hs-pop" id="header-search-results" role="listbox">
          <div className="hs-head">
            <span>Task</span>
            {res && <ModeChip mode={res.mode} tookMs={res.tookMs} />}
          </div>
          {loading && !res ? (
            <p className="hs-empty">검색 중…</p>
          ) : taskCount === 0 ? (
            <p className="hs-empty">'{term}'에 맞는 Task가 없어요</p>
          ) : (
            res!.items.map((it, i) => {
              const late = delayDays(it.task);
              return (
                <button
                  key={it.task.id}
                  type="button"
                  role="option"
                  aria-selected={active === i}
                  className={`hs-item ${active === i ? 'active' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick({ kind: 'task', id: it.task.id })}
                >
                  <span className="hs-item-main">
                    <strong>{it.task.title}</strong>
                    <MatchLine match={it.matches[0]} />
                  </span>
                  {late ? <StatusBadge status="delayed" /> : <StatusBadge status={it.task.status} />}
                </button>
              );
            })
          )}
          {comments.length > 0 && (
            <>
              <div className="hs-sep" />
              <div className="hs-head">
                <span>댓글</span>
              </div>
              {comments.map((c, j) => {
                const i = taskCount + j;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="option"
                    aria-selected={active === i}
                    className={`hs-item ${active === i ? 'active' : ''}`}
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick({ kind: 'comment', hit: c })}
                  >
                    <Avatar user={userById(c.actorId)} size={24} />
                    <span className="hs-item-main">
                      <strong>{c.taskTitle}</strong>
                      <span className="search-match">
                        <Highlighted text={c.body} ranges={hl(c.body, term)} />
                      </span>
                    </span>
                  </button>
                );
              })}
            </>
          )}
          {people.length > 0 && (
            <>
              <div className="hs-sep" />
              <div className="hs-head">
                <span>팀원</span>
              </div>
              {people.map((u, j) => {
                const i = taskCount + comments.length + j;
                return (
                  <button
                    key={u.id}
                    type="button"
                    role="option"
                    aria-selected={active === i}
                    className={`hs-item ${active === i ? 'active' : ''}`}
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick({ kind: 'member', user: u })}
                  >
                    <Avatar user={u} size={24} />
                    <span className="hs-item-main">
                      <strong>{u.name}</strong>
                      <span className="search-match">
                        {u.job} · {u.email}
                      </span>
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      )}
    </label>
  );
}
