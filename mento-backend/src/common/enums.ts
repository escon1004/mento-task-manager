export const ROLES = ['admin', 'manager', 'member', 'viewer'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_RANK: Record<Role, number> = { admin: 0, manager: 1, member: 2, viewer: 3 };

export const TASK_STATUSES = ['todo', 'progress', 'review', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_LABELS = ['plan', 'design', 'front', 'back', 'qa'] as const;
export type TaskLabel = (typeof TASK_LABELS)[number];
export const TASK_GROUPS = ['plan', 'design', 'dev', 'qa'] as const;
export type TaskGroup = (typeof TASK_GROUPS)[number];
export const PRIORITIES = ['high', 'medium', 'low'] as const;
export const WORKSPACE_ROLES = ['admin', 'member'] as const;

export const groupOfLabel = (label: TaskLabel): TaskGroup => (label === 'front' || label === 'back' ? 'dev' : label);

export const STATUS_LABEL: Record<TaskStatus, string> = { todo: '할 일', progress: '진행중', review: '검토', done: '완료' };

export const NOTIFICATION_TYPES = ['mention', 'assigned', 'task_delayed', 'due_today', 'invited', 'agent_nudge', 'access_request'] as const;
