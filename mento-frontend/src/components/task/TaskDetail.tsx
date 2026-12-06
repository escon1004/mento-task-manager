import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import type { Activity, Priority, Task, TaskStatus } from '../../api/types';
import { dayDiff, delayDays, mmdd, mmddWd, progressOf } from '../../lib/format';
import { useApp } from '../../store/AppContext';
import { Avatar, Icon, LabelTag, ProgressBar, Select, StatusBadge, STATUS_LABEL } from '../ui';
import { ChecklistAdd, ChecklistItem, taskTone } from './TaskParts';

const PRIORITY: Record<Priority, { label: string; color: string }> = {
  high: { label: '높음', color: '#F97316' },
  medium: { label: '보통', color: '#6366F1' },
  low: { label: '낮음', color: '#9CA3AF' },
};

export function TaskDetail({ task, onClose, mobile }: { task: Task; onClose: () => void; mobile?: boolean }) {
  const { userById, toggleChecklist, addChecklistItem, moveTask } = useApp();
  const commentRef = useRef<HTMLInputElement>(null);
  const done = task.checklist.filter((c) => c.done).length;
  const total = task.checklist.length;
  const pct = progressOf(task);
  const days = dayDiff(task.start, task.end) + 1;
  const assignee = userById(task.assigneeId);
  const late = delayDays(task);
  // activity is loaded per task (GET /tasks/{id}/activities); reload after checklist/status changes
  const [activity, setActivity] = useState<Activity[]>(task.activity);
  const loadedFor = useRef<string | null>(null);
  const doneSig = `${task.status}:${done}/${total}`;
  useEffect(() => {
    if (mobile) return;
    let live = true;
    // after a local change, give the optimistic PATCH time to land before re-reading
    const changed = loadedFor.current === task.id;
    loadedFor.current = task.id;
    const t = window.setTimeout(
      () =>
        api
          .listTaskActivity(task.id)
          .then((a) => live && setActivity(a))
          .catch(() => undefined),
      changed ? 800 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [task.id, doneSig, mobile]);

  return (
    <div className={`task-detail ${mobile ? 'mobile' : ''}`}>
      <div className="td-top">
        {mobile ? (
          <button type="button" className="td-back" onClick={onClose}>
            <Icon name="chevronLeft" size={20} /> 칸반 보드
          </button>
        ) : (
          <span className="td-crumb">칸반 보드 › {STATUS_LABEL[task.status]}</span>
        )}
        <span style={{ flex: 1 }} />
        <button type="button" className="btn btn-icon" aria-label="더보기">
          <Icon name="more" size={18} strokeWidth={3} />
        </button>
        {!mobile && (
          <button type="button" className="btn btn-icon" onClick={onClose} aria-label="닫기">
            <Icon name="close" size={20} />
          </button>
        )}
      </div>

      <div className="td-body">
        <LabelTag label={task.label} />
        <h2 className="td-title">{task.title}</h2>

        <dl className="td-props">
          <dt>상태</dt>
          <dd>
            <Select<TaskStatus>
              value={task.status}
              options={(['todo', 'progress', 'review', 'done'] as TaskStatus[]).map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
              onChange={(s) => moveTask(task.id, s)}
              render={() => <StatusBadge status={task.status} caret onClick={() => undefined} />}
            />
          </dd>
          <dt>담당자</dt>
          <dd className="td-person">
            <Avatar user={assignee} size={20} /> {assignee?.name}
          </dd>
          <dt>기간</dt>
          <dd>
            {mobile ? `${mmdd(task.start)} – ${mmdd(task.end)}` : `${mmddWd(task.start)} – ${mmddWd(task.end)}`} · {days}일
            {late > 0 && <span className="text-danger"> · D+{late}</span>}
          </dd>
          {!mobile && (
            <>
              <dt>우선순위</dt>
              <dd className="td-person">
                <span className="dot" style={{ background: PRIORITY[task.priority].color }} /> {PRIORITY[task.priority].label}
              </dd>
              <dt>참여자</dt>
              <dd className="td-person">
                <span className="avatar-stack">
                  {task.participantIds.map((id) => (
                    <Avatar key={id} user={userById(id)} size={20} />
                  ))}
                </span>
                <button type="button" className="td-add-person" aria-label="참여자 추가">
                  <Icon name="plus" size={10} />
                </button>
              </dd>
            </>
          )}
        </dl>

        <section className="td-progress">
          <div className="td-row">
            <h3>진행률</h3>
            <strong className="td-pct">{pct}%</strong>
          </div>
          <ProgressBar value={pct} tone={taskTone(task)} height={8} />
          <p className="td-note">
            체크리스트 {total}개 중 {done}개 완료 · 자동 계산
          </p>
        </section>

        <section>
          <div className="td-row">
            <h3>
              체크리스트{' '}
              <span className="td-count">
                {done}/{total}
              </span>
            </h3>
            {!mobile && (
              <button type="button" className="link-btn" onClick={() => document.querySelector<HTMLInputElement>('.check-add input')?.focus()}>
                + 항목 추가
              </button>
            )}
          </div>
          <ul className="checklist">
            {task.checklist.map((c) => (
              <ChecklistItem key={c.id} item={c} onToggle={() => toggleChecklist(task.id, c.id)} />
            ))}
          </ul>
          <ChecklistAdd compact={mobile} onAdd={(t) => addChecklistItem(task.id, t)} />
        </section>

        {!mobile && (
          <section className="td-activity">
            <h3>활동</h3>
            {activity.length === 0 && <p className="td-note">아직 활동이 없어요</p>}
            {activity.map((a) => (
              <div key={a.id} className="td-act">
                <Avatar user={userById(a.userId)} size={18} />
                <span className="td-act-text">{a.text}</span>
                <span className="td-note">{a.at}</span>
              </div>
            ))}
          </section>
        )}
      </div>
      <div className="td-comment">
        <input ref={commentRef} placeholder="댓글 입력... (@로 팀원 언급)" aria-label="댓글" />
      </div>
    </div>
  );
}
