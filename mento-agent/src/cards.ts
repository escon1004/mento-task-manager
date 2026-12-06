import { randomUUID } from 'node:crypto';
import type { AgentAction, TaskCard, ToolRecord } from './types.js';

const MAX_CARDS = 5;

/** Task objects (tool output shape `taskOut`) found in one tool result, in display order. */
function tasksIn(r: ToolRecord): any[] {
  const d = r.data;
  if (!d || r.isError) return [];
  switch (r.name) {
    case 'search_tasks':
      return d.items ?? [];
    case 'get_project_overview':
      return [...(d.delayedTasks ?? []), ...(d.dueSoonTasks ?? [])];
    case 'get_member_status':
      return [...(d.delayedTasks ?? []), ...(d.tasks ?? [])];
    case 'get_task':
      return [d];
    case 'search':
      return (d.items ?? []).map((x: any) => x.task);
    case 'get_blockers':
      return (d.items ?? []).map((x: any) => x.task);
    case 'propose_reschedule':
      return d.task ? [d.task] : [];
    default:
      return [];
  }
}

const card = (t: any): TaskCard => ({ taskId: t.id, title: t.title, assigneeId: t.assignee?.id ?? null, badge: t.badge ?? null });

/**
 * Cards for the answer: tasks the answer text names; if it names none, the tasks of the
 * last listing tool. Max 5, no duplicates.
 */
export function buildTaskCards(results: ToolRecord[], answer: string): TaskCard[] {
  const all = new Map<string, any>();
  for (const r of results) for (const t of tasksIn(r)) if (t?.id && !all.has(t.id)) all.set(t.id, t);
  const named = [...all.values()].filter((t) => answer.includes(t.title));
  if (named.length) return named.slice(0, MAX_CARDS).map(card);
  for (let i = results.length - 1; i >= 0; i--) {
    const ts = tasksIn(results[i]);
    if (ts.length) return ts.slice(0, MAX_CARDS).map(card);
  }
  return [];
}

const PROPOSAL_LABEL: Record<string, string> = {
  reschedule: '일정 조정 적용',
  update_task_status: '상태 변경 적용',
  toggle_checklist_item: '체크 적용',
  create_task: 'Task 만들기',
  notify_assignee: '알림 보내기',
  create_project: '프로젝트 만들기',
  update_task: '수정 적용',
  add_checklist_items: '체크리스트 추가',
  add_project_member: '멤버 추가',
};

export function proposalAction(p: any): AgentAction {
  return {
    id: p.proposalId,
    type: 'apply_proposal',
    label: PROPOSAL_LABEL[p.kind] ?? '적용',
    proposalId: p.proposalId,
    kind: p.kind,
    summary: p.summary,
    changes: p.changes,
    warnings: p.warnings ?? [],
  };
}

/** Confirm cards for proposals made in this turn + suggestion chips the user is allowed to use. */
export function buildActions(results: ToolRecord[], permissions: string[] | null): AgentAction[] {
  const proposals = results.filter((r) => !r.isError && r.data?.proposalId && r.data?.requiresConfirmation).map((r) => proposalAction(r.data));
  if (proposals.length) return proposals;
  if (!permissions) return [];

  const delayed = new Map<string, any>();
  for (const r of results) for (const t of tasksIn(r)) if (t?.isDelayed) delayed.set(t.id, t);
  if (!delayed.size) return [];
  const sorted = [...delayed.values()].sort((a, b) => b.delayDays - a.delayDays);
  const chips: AgentAction[] = [];
  if (permissions.includes('task.editAll'))
    chips.push({ id: `act_${randomUUID().slice(0, 8)}`, type: 'notify_assignees', label: '담당자에게 알림', params: { taskIds: sorted.map((t) => t.id) } });
  if (permissions.includes('project.gantt'))
    chips.push({ id: `act_${randomUUID().slice(0, 8)}`, type: 'propose_reschedule', label: '일정 조정 제안', params: { taskId: sorted[0].id } });
  return chips;
}

/** Permissions from a get_context result in this turn, if the model called it. */
export function permissionsFrom(results: ToolRecord[]): string[] | null {
  const ctx = results.find((r) => r.name === 'get_context' && !r.isError);
  return ctx ? (ctx.data?.permissions ?? []) : null;
}
