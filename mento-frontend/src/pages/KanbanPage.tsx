import { useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Label, Task, TaskStatus } from '../api/types';
import { TaskDetail } from '../components/task/TaskDetail';
import { TaskCard } from '../components/task/TaskParts';
import { AvatarStack, Button, Icon, LABEL_TEXT, Overlay, PageTitle, Select, STATUS_LABEL } from '../components/ui';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { dayDiff } from '../lib/format';
import { TODAY } from '../api/mockData';
import { useApp } from '../store/AppContext';
import './pages.css';

export const COLUMNS: { status: TaskStatus; dot: string }[] = [
  { status: 'todo', dot: '#9CA3AF' },
  { status: 'progress', dot: '#6366F1' },
  { status: 'review', dot: '#F59E0B' },
  { status: 'done', dot: '#10B981' },
];

type Period = 'week' | 'all';

function useFilteredTasks() {
  const { tasks } = useApp();
  const [member, setMember] = useState('all');
  const [period, setPeriod] = useState<Period>('week');
  const [label, setLabel] = useState<'all' | Label>('all');
  const filtered = useMemo(
    () =>
      tasks.filter(
        (t) =>
          (member === 'all' || t.assigneeId === member || t.participantIds.includes(member)) &&
          (label === 'all' || t.label === label) &&
          // "이번 주" = tasks that started by the end of the work week (12.10)
          (period === 'all' || dayDiff(t.start, TODAY) >= -4),
      ),
    [tasks, member, period, label],
  );
  return { filtered, member, setMember, period, setPeriod, label, setLabel };
}

export function KanbanPage() {
  const bp = useBreakpoint();
  const { taskId } = useParams();
  const navigate = useNavigate();
  const { tasks } = useApp();
  const open = taskId ? tasks.find((t) => t.id === taskId) : undefined;

  if (bp === 'mobile') {
    if (taskId) return open ? <TaskDetail task={open} mobile onClose={() => navigate('/kanban')} /> : null;
    return <MobileKanban />;
  }
  return (
    <>
      <DesktopKanban />
      {open && (
        <>
          <div className={`drawer-backdrop ${bp}`} onClick={() => navigate('/kanban')} />
          <aside className={`task-drawer ${bp}`} aria-label="Task 상세">
            <TaskDetail task={open} onClose={() => navigate('/kanban')} />
          </aside>
        </>
      )}
    </>
  );
}

function DesktopKanban() {
  const { project, members, userById, moveTask, users } = useApp();
  const navigate = useNavigate();
  const { filtered, member, setMember, period, setPeriod, label, setLabel } = useFilteredTasks();
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<TaskStatus | null>(null);
  const dragTask = filtered.find((t) => t.id === dragId);
  const memberUsers = members.filter((m) => m.userId).map((m) => userById(m.userId));

  const onDrop = (status: TaskStatus) => {
    if (dragId && dragTask?.status !== status) moveTask(dragId, status);
    setDragId(null);
    setOver(null);
  };

  if (!project) return null;
  return (
    <div className="kanban">
      <PageTitle title="칸반 보드" description={`${project.name} · Task ${filtered.length}개`} actions={<Button icon="plus">새 Task</Button>} />
      <div className="kanban-filters">
        <Select
          value={member}
          onChange={setMember}
          options={[{ value: 'all', label: '전체 팀원' }, ...members.filter((m) => m.userId).map((m) => ({ value: m.userId!, label: users.find((u) => u.id === m.userId)?.name ?? '' }))]}
        />
        <Select<Period>
          value={period}
          onChange={setPeriod}
          options={[
            { value: 'week', label: '이번 주' },
            { value: 'all', label: '전체 기간' },
          ]}
        />
        <Select<'all' | Label>
          value={label}
          onChange={setLabel}
          options={[{ value: 'all', label: '라벨' }, ...(Object.keys(LABEL_TEXT) as Label[]).map((l) => ({ value: l, label: LABEL_TEXT[l] }))]}
        />
        <span style={{ flex: 1 }} />
        <AvatarStack users={memberUsers} max={4} />
      </div>
      <div className="kanban-board">
        {COLUMNS.map(({ status, dot }) => {
          const items = filtered.filter((t) => t.status === status).sort((a, b) => (a.boardOrder ?? 99) - (b.boardOrder ?? 99));
          const showDrop = dragId && over === status && dragTask?.status !== status;
          return (
            <section
              key={status}
              className={`kanban-col ${showDrop ? 'over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (over !== status) setOver(status);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((o) => (o === status ? null : o));
              }}
              onDrop={(e) => {
                e.preventDefault();
                onDrop(status);
              }}
              aria-label={STATUS_LABEL[status]}
            >
              <header className="kanban-col-head">
                <i style={{ background: dot }} />
                <span>{STATUS_LABEL[status]}</span>
                <span className="kanban-count">{items.length}</span>
              </header>
              <div className="kanban-cards">
                {items.map((t) => (
                  <TaskCard
                    key={t.id}
                    task={t}
                    draggable
                    dragging={dragId === t.id}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', t.id);
                      setDragId(t.id);
                    }}
                    onDragEnd={() => {
                      setDragId(null);
                      setOver(null);
                    }}
                    onOpen={() => navigate(`/kanban/task/${t.id}`)}
                  />
                ))}
                {showDrop && <div className="drop-zone">여기에 놓기</div>}
                {status === 'todo' && (
                  <button type="button" className="add-task">
                    + Task 추가
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function MobileKanban() {
  const navigate = useNavigate();
  const { moveTask } = useApp();
  const { filtered } = useFilteredTasks();
  const [idx, setIdx] = useState(1); // 진행중 like the mockup
  const [moving, setMoving] = useState<Task | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const press = useRef<number | null>(null);
  const longPressed = useRef(false);
  const status = COLUMNS[idx].status;
  const items = filtered.filter((t) => t.status === status).sort((a, b) => (a.boardOrder ?? 99) - (b.boardOrder ?? 99));

  const startPress = (t: Task) => {
    longPressed.current = false;
    press.current = window.setTimeout(() => {
      longPressed.current = true;
      navigator.vibrate?.(20);
      setMoving(t);
    }, 500);
  };
  const cancelPress = () => press.current && window.clearTimeout(press.current);

  return (
    <div className="m-kanban">
      <div className="m-page-title">
        <h1>칸반 보드</h1>
        <button type="button" className="btn btn-icon" aria-label="필터">
          <Icon name="filter" size={20} />
        </button>
      </div>
      <div className="stage-tabs" role="tablist">
        {COLUMNS.map((c, i) => (
          <button key={c.status} type="button" role="tab" aria-selected={i === idx} className={i === idx ? 'active' : ''} onClick={() => setIdx(i)}>
            {STATUS_LABEL[c.status]} {filtered.filter((t) => t.status === c.status).length}
          </button>
        ))}
      </div>
      <div
        className="m-kanban-list"
        onTouchStart={(e) => (touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })}
        onTouchMove={(e) => {
          if (!touch.current) return;
          const dx = e.touches[0].clientX - touch.current.x;
          const dy = e.touches[0].clientY - touch.current.y;
          if (Math.abs(dx) > 10 || Math.abs(dy) > 10) cancelPress();
        }}
        onTouchEnd={(e) => {
          if (!touch.current) return;
          const dx = e.changedTouches[0].clientX - touch.current.x;
          const dy = e.changedTouches[0].clientY - touch.current.y;
          if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) setIdx((i) => Math.min(COLUMNS.length - 1, Math.max(0, i + (dx < 0 ? 1 : -1))));
          touch.current = null;
        }}
      >
        {items.map((t) => (
          <div
            key={t.id}
            onTouchStart={() => startPress(t)}
            onTouchEnd={cancelPress}
            onContextMenu={(e) => {
              e.preventDefault();
              setMoving(t);
            }}
          >
            <TaskCard
              task={t}
              compactMobile
              onOpen={() => {
                if (!longPressed.current) navigate(`/kanban/task/${t.id}`);
              }}
            />
          </div>
        ))}
        {items.length === 0 && <p className="m-empty">이 단계에 Task가 없어요</p>}
        <div className="dots" aria-hidden="true">
          {COLUMNS.map((c, i) => (
            <i key={c.status} className={i === idx ? 'on' : ''} />
          ))}
        </div>
        <p className="m-hint">좌우로 밀어 단계 이동 · 길게 눌러 카드 옮기기</p>
      </div>
      <button type="button" className="fab" aria-label="새 Task">
        <Icon name="plus" size={26} />
      </button>

      {moving && (
        <Overlay onClose={() => setMoving(null)} className="sheet-overlay">
          <div className="sheet" role="dialog" aria-label="단계 이동">
            <span className="sheet-handle" />
            <h2 className="sheet-title">'{moving.title}' 옮기기</h2>
            <div className="move-options">
              {COLUMNS.map((c, i) => (
                <button
                  key={c.status}
                  type="button"
                  disabled={c.status === moving.status}
                  onClick={() => {
                    moveTask(moving.id, c.status);
                    setMoving(null);
                    setIdx(i);
                  }}
                >
                  <i style={{ background: c.dot }} /> {STATUS_LABEL[c.status]}
                  {c.status === moving.status && <span className="muted"> · 현재</span>}
                </button>
              ))}
            </div>
          </div>
        </Overlay>
      )}
    </div>
  );
}
