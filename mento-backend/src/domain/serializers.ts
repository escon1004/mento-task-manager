import type { Activity, ActivityMention, ChecklistItem, Milestone, Project, Task, TaskDependency, TaskParticipant, User } from '@prisma/client';
import { ts } from '../common/dates';
import { delayDaysOf, progressOf } from './calc';

export const taskInclude = {
  participants: true,
  dependsOn: true,
  checklist: { select: { done: true } },
} as const;

export type TaskRow = Task & {
  participants: TaskParticipant[];
  dependsOn: TaskDependency[];
  checklist: { done: boolean }[];
};

export const toUserBrief = (u: Pick<User, 'id' | 'name' | 'email' | 'job' | 'color'>) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  job: u.job,
  color: u.color,
});

export const toUser = (u: User) => ({ ...toUserBrief(u), avatarUrl: u.avatarUrl ?? null, online: false });

export function taskProgress(t: Pick<Task, 'status'> & { checklist: { done: boolean }[] }) {
  const done = t.checklist.filter((c) => c.done).length;
  const total = t.checklist.length;
  return { checklistDone: done, checklistTotal: total, progress: progressOf(done, total, t.status) };
}

export function toTask(t: TaskRow, today: string) {
  const delayDays = delayDaysOf(t, today);
  return {
    id: t.id,
    projectId: t.projectId,
    title: t.title,
    label: t.label,
    group: t.group,
    status: t.status,
    priority: t.priority,
    assigneeId: t.assigneeId,
    participantIds: t.participants.map((p) => p.userId),
    startDate: t.startDate,
    endDate: t.endDate,
    expectedEndDate: t.expectedEndDate ?? null,
    boardOrder: t.boardOrder,
    dependsOn: t.dependsOn.map((d) => d.dependsOnId),
    ...taskProgress(t),
    delayDays,
    isDelayed: delayDays > 0,
    updatedAt: ts(t.updatedAt)!,
  };
}
export type TaskDto = ReturnType<typeof toTask>;

/** The `task` part returned by every checklist mutation (spec §7). */
export function toTaskProgress(t: TaskRow, today: string) {
  const full = toTask(t, today);
  return {
    id: full.id,
    checklistDone: full.checklistDone,
    checklistTotal: full.checklistTotal,
    progress: full.progress,
    delayDays: full.delayDays,
    isDelayed: full.isDelayed,
    updatedAt: full.updatedAt,
  };
}

export const toChecklistItem = (c: ChecklistItem) => ({
  id: c.id,
  taskId: c.taskId,
  text: c.text,
  done: c.done,
  dueDate: c.dueDate,
  assigneeId: c.assigneeId,
  order: c.order,
  doneAt: ts(c.doneAt),
  doneBy: c.doneById ?? null,
});

export function toTaskDetail(t: TaskRow, items: ChecklistItem[], today: string) {
  return {
    ...toTask(t, today),
    description: t.description,
    checklist: items.map(toChecklistItem),
    createdBy: t.createdById ?? null,
    createdAt: ts(t.createdAt)!,
  };
}

export const toActivity = (a: Activity & { mentions?: ActivityMention[] }) => ({
  id: a.id,
  taskId: a.taskId ?? null,
  projectId: a.projectId,
  type: a.type,
  actorId: a.actorId ?? null,
  actorKind: a.actorKind,
  text: a.text,
  createdAt: ts(a.createdAt)!,
  comment: a.type === 'comment' ? { body: a.commentBody ?? '', mentions: (a.mentions ?? []).map((m) => m.userId) } : null,
  ...fromTo(a.payload),
});

/** status/assignee/date changes keep { from, to } in the payload; exposed top-level for MCP */
function fromTo(payload: string | null): { from: unknown; to: unknown } {
  if (!payload) return { from: null, to: null };
  try {
    const p = JSON.parse(payload) as { from?: unknown; to?: unknown };
    return { from: p.from ?? null, to: p.to ?? null };
  } catch {
    return { from: null, to: null };
  }
}

export const toMilestone = (m: Milestone) => ({ id: m.id, name: m.name, date: m.date, group: m.group ?? null });

export function toProject(
  p: Project,
  extra: { myRole: string; lastOpenedAt: Date | null; memberCount: number; taskCount: number },
) {
  return {
    id: p.id,
    name: p.name,
    mark: p.mark,
    description: p.description,
    color: p.color,
    startDate: p.startDate,
    endDate: p.endDate,
    myRole: extra.myRole,
    memberCount: extra.memberCount,
    taskCount: extra.taskCount,
    archivedAt: ts(p.archivedAt),
    lastOpenedAt: ts(extra.lastOpenedAt),
    createdAt: ts(p.createdAt)!,
    updatedAt: ts(p.updatedAt)!,
  };
}
