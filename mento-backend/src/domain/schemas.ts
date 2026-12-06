/**
 * Response shapes (spec §1) as zod schemas. Used only for the OpenAPI document (docs/openapi.json),
 * which the MCP server and frontend generate their types from.
 */
import { z } from 'zod';
import { PRIORITIES, ROLES, TASK_GROUPS, TASK_LABELS, TASK_STATUSES } from '../common/enums';

const date = z.string().describe('YYYY-MM-DD');
const instant = z.string().describe('ISO 8601 with offset, e.g. 2026-12-06T10:13:00+09:00');
const nullable = <T extends z.ZodType>(t: T) => t.nullable();

const UserBrief = z.object({ id: z.string(), name: z.string(), email: z.string(), job: z.string(), color: z.string() });
const User = UserBrief.extend({ avatarUrl: nullable(z.string()), online: z.boolean() });

const Project = z.object({
  id: z.string(),
  name: z.string(),
  mark: z.string(),
  description: z.string(),
  color: z.string(),
  startDate: date,
  endDate: date,
  myRole: z.enum(ROLES),
  memberCount: z.number().int(),
  taskCount: z.number().int(),
  archivedAt: nullable(instant),
  lastOpenedAt: nullable(instant),
  createdAt: instant,
  updatedAt: instant,
  progress: z.number().int().describe('average task progress').optional(),
});

const Task = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  label: z.enum(TASK_LABELS),
  group: z.enum(TASK_GROUPS),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(PRIORITIES),
  assigneeId: z.string(),
  participantIds: z.array(z.string()),
  startDate: date,
  endDate: date,
  expectedEndDate: nullable(date),
  boardOrder: z.number(),
  dependsOn: z.array(z.string()),
  checklistDone: z.number().int(),
  checklistTotal: z.number().int(),
  progress: z.number().int().describe('0–100; empty checklist: done → 100, else 0'),
  delayDays: z.number().int(),
  isDelayed: z.boolean(),
  updatedAt: instant,
});

const ChecklistItem = z.object({
  id: z.string(),
  taskId: z.string(),
  text: z.string(),
  done: z.boolean(),
  dueDate: date,
  assigneeId: z.string(),
  order: z.number().int(),
  doneAt: nullable(instant),
  doneBy: nullable(z.string()),
});

const TaskDetail = Task.extend({
  description: z.string(),
  checklist: z.array(ChecklistItem),
  createdBy: nullable(z.string()),
  createdAt: instant,
});

const TaskProgress = Task.pick({ id: true, checklistDone: true, checklistTotal: true, progress: true, delayDays: true, isDelayed: true, updatedAt: true });

const Activity = z.object({
  id: z.string(),
  taskId: nullable(z.string()),
  projectId: z.string(),
  type: z.string().describe('created | status_changed | assignee_changed | date_changed | checklist_done | checklist_undone | comment | …'),
  actorId: nullable(z.string()),
  actorKind: z.enum(['user', 'agent']),
  text: z.string(),
  createdAt: instant,
  comment: nullable(z.object({ body: z.string(), mentions: z.array(z.string()) })),
  from: z.unknown().describe('previous value for status/assignee/date changes, else null'),
  to: z.unknown(),
});

const ProjectMember = z.object({
  projectId: z.string(),
  userId: nullable(z.string()),
  user: nullable(UserBrief),
  email: z.string(),
  role: z.enum(ROLES),
  status: z.enum(['active', 'vacation', 'invited']),
  vacationUntil: nullable(date),
  invitationId: nullable(z.string()),
  invitedAt: nullable(instant),
  activeTaskCount: z.number().int().describe('open (todo/progress/review) tasks this person owns'),
  isOverloaded: z.boolean(),
  taskCount: z.number().int().describe('all tasks this person owns'),
  progress: z.number().int().describe('average progress of owned tasks'),
  delayedCount: z.number().int().describe('open owned tasks that are delayed'),
});

const Milestone = z.object({ id: z.string(), name: z.string(), date, group: nullable(z.enum(TASK_GROUPS)) });

const Stats = z.object({
  total: z.number().int(),
  done: z.number().int(),
  progress: z.number().int(),
  review: z.number().int(),
  todo: z.number().int().describe('total − done − progress'),
  donePercent: z.number().int(),
  dueThisWeek: z.number().int(),
  dueToday: z.number().int(),
  delayed: z.number().int(),
});
const Period = z.object({ weekStart: date, weekEnd: date, label: z.string() });
const Dashboard = z.object({
  period: Period,
  stats: Stats,
  memberProgress: z.array(z.object({ userId: z.string(), name: z.string(), job: z.string(), color: z.string(), progress: z.number().int() })),
  upcomingTasks: z.array(Task),
});

const Overview = z.object({
  project: Project,
  period: z.object({ startDate: date, endDate: date, elapsedPercent: z.number().int(), daysLeft: z.number().int() }),
  progress: z.number().int().describe('average task progress'),
  counts: z.object({ total: z.number().int(), todo: z.number().int(), progress: z.number().int(), review: z.number().int(), done: z.number().int() }),
  delayedCount: z.number().int(),
  dueSoonCount: z.number().int(),
  delayedTasks: z.array(Task).describe('top 5 by delay'),
  dueSoonTasks: z.array(Task).describe('top 5: not done, not delayed, endDate within 3 days'),
  milestones: z.array(Milestone.extend({ daysLeft: z.number().int() })),
  overloadedMembers: z.array(z.object({ userId: z.string(), name: z.string(), activeTaskCount: z.number().int() })),
  onVacation: z.array(z.object({ userId: z.string(), name: z.string(), vacationUntil: date })),
  overloadThreshold: z.number().int(),
  today: date,
  week: Period,
  stats: Stats,
  upcomingTasks: z.array(Task),
});
const ProgressTrend = z.object({
  weeks: z.array(z.object({ weekStart: date, weekEnd: date, doneChecklistItems: z.number().int(), doneTasks: z.number().int(), progressPercent: z.number().int() })),
});

const RoleRow = z.object({ role: z.enum(ROLES), label: z.string(), description: z.string(), memberCount: z.number().int(), locked: z.boolean() });
const Permissions = z.object({
  roles: z.array(RoleRow),
  definitions: z.array(z.object({ id: z.string(), group: z.string(), label: z.string() })),
  matrix: z.record(z.string(), z.record(z.enum(ROLES), z.boolean())),
  updatedAt: instant,
  updatedBy: nullable(z.string()),
});

const ScheduleCell = z.object({ date, taskCount: nullable(z.number().int()), vacation: z.boolean() });
const WeeklySchedule = z.object({
  weekStart: date,
  days: z.array(z.object({ date, label: z.string() })),
  rows: z.array(z.object({ userId: z.string(), cells: z.array(ScheduleCell) })),
  heavyThreshold: z.number().int(),
});

const Absence = z.object({ id: z.string(), userId: z.string(), startDate: date, endDate: date, note: z.string(), createdAt: instant });

const Notification = z.object({
  id: z.string(),
  type: z.string(),
  projectId: nullable(z.string()),
  taskId: nullable(z.string()),
  actorId: nullable(z.string()),
  text: z.string(),
  createdAt: instant,
  readAt: nullable(instant),
});

const AgentMessage = z.object({
  id: z.string(),
  role: z.enum(['agent', 'user']),
  content: z.string(),
  createdAt: instant,
  tasks: z.array(z.object({ taskId: nullable(z.string()), title: z.string(), assigneeId: nullable(z.string()), badge: z.string() })),
  conversationId: z.string().optional(),
  actions: z.array(
    z
      .object({ id: z.string(), type: z.string(), label: z.string(), status: z.string().optional() })
      .passthrough()
      .describe('agent actions also carry proposalId, kind, summary, changes, warnings, params'),
  ),
  model: nullable(z.string()),
});
const AgentConversation = z.object({ id: z.string(), projectId: z.string(), title: z.string(), lastMessageAt: instant, createdAt: instant });

const Change = z.object({ taskId: z.string(), field: z.string(), from: nullable(z.string()), to: nullable(z.string()) });

const LlmSettings = z.object({
  chat: z.object({
    provider: z.string(),
    baseUrl: nullable(z.string()),
    hasApiKey: z.boolean(),
    apiKeyLast4: nullable(z.string()),
    model: nullable(z.string()),
    temperature: z.number(),
    maxTokens: z.number().int(),
  }),
  embedding: z.object({
    sameAsChat: z.boolean(),
    baseUrl: nullable(z.string()),
    hasApiKey: z.boolean(),
    apiKeyLast4: nullable(z.string()),
    model: nullable(z.string()),
    dimension: nullable(z.number().int()),
  }),
  updatedAt: nullable(instant),
  updatedBy: nullable(z.object({ id: z.string(), name: z.string() })),
});

const Memory = z.object({
  id: z.string(),
  scope: z.enum(['user', 'project']),
  kind: z.enum(['preference', 'decision', 'fact']),
  text: z.string(),
  projectId: nullable(z.string()),
  source: z.object({
    conversationId: nullable(z.string()).describe("null unless it is the caller's own conversation"),
    conversationTitle: nullable(z.string()),
    messageId: nullable(z.string()),
    projectId: nullable(z.string()),
    createdAt: instant,
  }),
  createdAt: instant,
  lastUsedAt: nullable(instant),
  canDelete: z.boolean(),
});
const SearchMatch = z.object({
  field: z.enum(['title', 'description', 'checklist', 'comment']),
  snippet: z.string(),
  highlights: z.array(z.tuple([z.number().int(), z.number().int()])).describe('[start, end) offsets into snippet'),
  activityId: z.string().optional(),
});
const IndexStatus = z.object({
  status: z.enum(['ready', 'indexing', 'error']),
  pending: z.number().int(),
  counts: z.object({ task: z.number().int(), comment: z.number().int(), memory: z.number().int(), total: z.number().int(), sparseOnly: z.number().int() }),
  collection: z.string(),
  alias: z.string(),
  lastIndexedAt: nullable(instant),
  job: nullable(z.object({ id: z.string(), processed: z.number().int(), total: z.number().int() })),
  error: nullable(z.string()).optional(),
});
const SearchSettings = z.object({
  qdrant: z.object({ url: z.string(), hasApiKey: z.boolean(), apiKeyLast4: nullable(z.string()), collection: z.string() }),
  search: z.object({
    defaultMode: z.enum(['hybrid', 'semantic', 'keyword']),
    sources: z.object({ task: z.boolean(), checklist: z.boolean(), comment: z.boolean() }),
    tokenizer: z.enum(['ko_bigram', 'whitespace']),
    candidates: z.number().int(),
  }),
  index: IndexStatus,
  updatedAt: nullable(instant),
  updatedBy: nullable(z.object({ id: z.string(), name: z.string() })),
});

const cursorPage = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: nullable(z.string()) });

export const S = {
  UserBrief,
  User,
  Project,
  Task,
  TaskDetail,
  TaskProgress,
  ChecklistItem,
  Activity,
  ProjectMember,
  Milestone,
  Dashboard,
  Overview,
  ProgressTrend,
  Permissions,
  WeeklySchedule,
  Absence,
  Notification,
  AgentMessage,
  LlmSettings,
  LoginResponse: z.object({ accessToken: z.string(), expiresIn: z.number().int(), user: UserBrief }),
  RefreshResponse: z.object({ accessToken: z.string(), expiresIn: z.number().int() }),
  Me: z.object({
    user: User,
    workspace: z.object({ id: z.string(), name: z.string(), myRole: z.enum(['admin', 'member']) }),
  }),
  UserList: z.object({ items: z.array(UserBrief.extend({ projectCount: z.number().int() })) }),
  ProjectList: z.object({ items: z.array(Project) }),
  TaskList: z.object({
    items: z.array(Task.extend({ checklist: z.array(ChecklistItem).optional().describe('only with include=checklist') })),
    total: z.number().int(),
    nextCursor: nullable(z.string()),
  }),
  MyTasks: z.object({ items: z.array(Task), count: z.number().int() }),
  ChecklistMutation: z.object({ item: ChecklistItem, task: TaskProgress }),
  ChecklistDelete: z.object({ task: TaskProgress }),
  ChecklistOrder: z.object({ items: z.array(ChecklistItem) }),
  ActivityPage: cursorPage(Activity),
  ProjectActivityPage: cursorPage(Activity).extend({ total: z.number().int() }),
  MilestoneList: z.object({ items: z.array(Milestone) }),
  WorkspaceMembers: z.object({
    items: z.array(
      z.object({
        user: UserBrief,
        status: z.enum(['active', 'vacation']),
        vacationUntil: nullable(date),
        projects: z.array(z.object({ projectId: z.string(), projectName: z.string(), role: z.enum(ROLES) })),
      }),
    ),
    total: z.number().int(),
  }),
  MemberList: z.object({ items: z.array(ProjectMember), summary: z.object({ memberCount: z.number().int(), invitedCount: z.number().int() }) }),
  MemberRemoved: z.object({ orphanedTaskCount: z.number().int() }),
  MemberStatus: z.object({
    member: ProjectMember,
    range: z.object({ from: date, to: date }),
    tasks: z.array(Task).describe('open owned tasks overlapping the range'),
    delayedTasks: z.array(Task),
    vacation: nullable(z.object({ from: date, until: date })).describe('absence covering today, else the next one'),
    days: z.array(z.object({ date, label: z.string(), taskCount: nullable(z.number().int()), vacation: z.boolean() })).describe('weekdays only'),
    heavyThreshold: z.number().int(),
    openTaskCount: z.number().int(),
    delayedCount: z.number().int(),
    isOverloaded: z.boolean(),
    absences: z.array(Absence),
  }),
  MyPermissions: z.object({ role: z.enum(ROLES), permissions: z.array(z.string()) }),
  AbsenceList: z.object({ items: z.array(Absence) }),
  Search: z.object({
    tasks: z.array(z.object({ id: z.string(), projectId: z.string(), projectName: z.string(), title: z.string(), status: z.enum(TASK_STATUSES), assigneeId: z.string() })),
    users: z.array(z.object({ id: z.string(), name: z.string(), email: z.string(), color: z.string() })),
    comments: z.array(
      z.object({ id: z.string(), taskId: nullable(z.string()), projectId: z.string(), taskTitle: nullable(z.string()), body: z.string(), actorId: nullable(z.string()), createdAt: instant }),
    ),
  }),
  ChecklistItemRef: z.object({ item: ChecklistItem, taskId: z.string(), projectId: z.string() }),
  NotificationPage: cursorPage(Notification).extend({ unreadCount: z.number().int() }),
  UnreadCount: z.object({ unreadCount: z.number().int() }),
  AgentMessagePage: cursorPage(AgentMessage),
  AgentSendJson: z.object({
    userMessage: AgentMessage,
    reply: AgentMessage.extend({ usedMemoryIds: z.array(z.string()) }),
    conversation: z.object({ id: z.string(), title: z.string(), lastMessageAt: instant }),
  }),
  AgentActionResult: z.object({
    status: z.enum(['done', 'needs_confirmation', 'failed', 'cancelled']),
    message: nullable(z.object({ content: z.string() }).passthrough()).optional().describe('agent actions: the agent reply as-is'),
    reply: nullable(AgentMessage).describe('the stored conversation message'),
    changes: z.array(z.any()),
  }),
  AgentConversation,
  AgentConversationList: z.object({ items: z.array(AgentConversation) }),
  LlmSettingsSaved: LlmSettings.extend({ settings: LlmSettings, reindex: z.object({ required: z.boolean(), jobId: nullable(z.string()) }) }),
  LlmTest: z.object({
    ok: z.boolean(),
    latencyMs: nullable(z.number().int()),
    toolCalling: nullable(z.boolean()),
    dimension: nullable(z.number().int()),
    error: nullable(z.object({ code: z.string(), message: z.string() })),
  }),
  LlmModels: z.object({ models: z.array(z.string()) }),
  MemoryPage: z.object({ items: z.array(Memory), nextCursor: nullable(z.string()), counts: z.object({ all: z.number().int(), user: z.number().int(), project: z.number().int() }) }),
  MemorySearch: z.object({
    mode: z.enum(['hybrid', 'keyword']),
    items: z.array(Memory.extend({ score: z.number() })),
    nextCursor: z.null(),
    counts: z.object({ all: z.number().int(), user: z.number().int(), project: z.number().int() }),
  }),
  AgentSettings: z.object({ memoryEnabled: z.boolean(), updatedAt: nullable(instant), updatedBy: nullable(z.object({ id: z.string(), name: z.string() })) }),
  SearchSettings,
  SearchSaveResult: z.object({ settings: SearchSettings, reindex: z.object({ required: z.boolean(), jobId: nullable(z.string()) }) }),
  SearchTest: z.object({ ok: z.boolean(), version: nullable(z.string()), latencyMs: nullable(z.number().int()), error: nullable(z.object({ code: z.string(), message: z.string() })) }),
  ReindexStarted: z.object({ jobId: z.string() }),
  TaskSearchResult: z.object({
    mode: z.enum(['hybrid', 'semantic', 'keyword']),
    tookMs: z.number().int(),
    items: z.array(z.object({ task: Task, score: z.number(), sources: z.array(z.enum(['dense', 'sparse'])), matches: z.array(SearchMatch) })),
  }),
  ReindexJob: z.object({ status: z.enum(['queued', 'running', 'done', 'failed']), processed: z.number().int(), total: z.number().int(), startedAt: nullable(instant), finishedAt: nullable(instant) }),
  ActivityList: cursorPage(Activity),
};
