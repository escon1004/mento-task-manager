import { useState, type DragEvent } from 'react';
import type { ChecklistItem as CI, Task } from '../../api/types';
import { checkCount, delayDays, mmdd, progressOf } from '../../lib/format';
import { useApp } from '../../store/AppContext';
import { Avatar, Icon, LabelTag, ProgressBar } from '../ui';
import './task.css';

export function taskTone(t: Task): 'delayed' | 'done' | 'default' {
  if (delayDays(t) > 0) return 'delayed';
  if (t.status === 'done' || progressOf(t) === 100) return 'done';
  return 'default';
}

export function TaskCard({
  task,
  onOpen,
  draggable,
  onDragStart,
  onDragEnd,
  dragging,
  compactMobile,
}: {
  task: Task;
  onOpen?: () => void;
  draggable?: boolean;
  onDragStart?: (e: DragEvent) => void;
  onDragEnd?: () => void;
  dragging?: boolean;
  compactMobile?: boolean;
}) {
  const { userById } = useApp();
  const late = delayDays(task);
  const tone = taskTone(task);
  return (
    <article
      className={`task-card ${late ? 'delayed' : ''} ${task.status === 'done' ? 'is-done' : ''} ${dragging ? 'dragging' : ''} ${compactMobile ? 'mobile' : ''}`}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      onKeyDown={(e) => e.key === 'Enter' && onOpen?.()}
      tabIndex={0}
      role="button"
      aria-label={`${task.title} 열기`}
    >
      <LabelTag label={task.label} />
      <h3 className="task-card-title">{task.title}</h3>
      <ProgressBar value={progressOf(task)} tone={tone} height={4} />
      <div className="task-card-meta">
        <span>☑ {checkCount(task)}</span>
        {late ? <span className="text-danger">D+{late}</span> : <span>{mmdd(task.end)}</span>}
        <span style={{ flex: 1 }} />
        <Avatar user={userById(task.assigneeId)} size={20} />
      </div>
    </article>
  );
}

export function ChecklistItem({ item, onToggle }: { item: CI; onToggle: () => void }) {
  const { userById } = useApp();
  return (
    <li className={`check-item ${item.done ? 'done' : ''}`}>
      <span className="check-grip" aria-hidden="true">
        <Icon name="grip" size={12} strokeWidth={3} />
      </span>
      <label className="check-label">
        <input type="checkbox" checked={item.done} onChange={onToggle} />
        <span className="check-box">{item.done && <Icon name="check" size={12} strokeWidth={3} />}</span>
        <span className="check-text">{item.text}</span>
      </label>
      <span className="check-due">{mmdd(item.due)}</span>
      <Avatar user={userById(item.assigneeId)} size={18} />
    </li>
  );
}

export function ChecklistAdd({ onAdd, compact }: { onAdd: (t: string) => void; compact?: boolean }) {
  const [v, setV] = useState('');
  return (
    <form
      className="check-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (v.trim()) onAdd(v.trim());
        setV('');
      }}
    >
      <span>+</span>
      <input value={v} onChange={(e) => setV(e.target.value)} placeholder={compact ? '새 항목 추가' : '새 항목을 입력하고 Enter'} aria-label="새 체크리스트 항목" />
    </form>
  );
}
