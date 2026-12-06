/**
 * Real API (mento-backend, /api/v1). Same signatures as the mock in client.ts; the mappers below turn
 * server DTOs into the screen types in types.ts. `userId` / `asAdmin` arguments exist only for the mock:
 * here the server reads the user from the token.
 */
import type { Api } from './client';
import { request, tokens } from './http';
import type {
  Activity,
  AgentSettings,
  ChecklistItem,
  CommentHit,
  DashboardData,
  LlmSaveResult,
  LlmSettings,
  LlmTestResult,
  MemoryPage,
  PermissionMatrix,
  Project,
  ProjectMember,
  ProjectStats,
  ReindexJobStatus,
  Role,
  SearchSaveResult,
  SearchSettings,
  SearchTestResult,
  Task,
  TaskSearchItem,
  TaskSearchResult,
  User,
  WeeklySchedule,
} from './types';

/* ---------- server DTOs (only the fields the UI reads) ---------- */
interface UserDto {
  id: string;
  name: string;
  email: string;
  job: string;
  color: string;
  online?: boolean;
}
interface ProjectDto {
  id: string;
  name: string;
  mark: string;
  description: string;
  color: string;
  startDate: string;
  endDate: string;
  myRole: Role;
  memberCount: number;
  taskCount: number;
  lastOpenedAt: string | null;
}
interface MemberDto {
  projectId: string;
  userId: string | null;
  email: string;
  role: Role;
  status: 'active' | 'vacation' | 'invited';
  vacationUntil: string | null;
  invitationId: string | null;
  invitedAt: string | null;
  activeTaskCount: number;
  isOverloaded: boolean;
  progress: number;
}
export interface TaskDto {
  id: string;
  projectId: string;
  title: string;
  label: Task['label'];
  group: Task['group'];
  status: Task['status'];
  priority: Task['priority'];
  assigneeId: string;
  participantIds: string[];
  startDate: string;
  endDate: string;
  expectedEndDate: string | null;
  boardOrder: number;
  dependsOn: string[];
}
interface WorkspaceMemberDto {
  user: UserDto;
  status: 'active' | 'vacation';
  vacationUntil: string | null;
  projects: { projectId: string; projectName: string; role: Role }[];
}
interface ChecklistDto {
  id: string;
  text: string;
  done: boolean;
  dueDate: string | null;
  assigneeId: string;
}
interface TaskDetailDto extends TaskDto {
  description: string;
  checklist: ChecklistDto[];
}
interface ActivityDto {
  id: string;
  type: string;
  actorId: string | null;
  text: string;
  createdAt: string;
  comment: { body: string } | null;
}
interface MilestoneDto {
  id: string;
  name: string;
  date: string;
  group: Task['group'] | null;
}

/* ---------- mappers ---------- */
const toUser = (u: UserDto, workspaceRole?: User['workspaceRole']): User => ({ id: u.id, name: u.name, email: u.email, job: u.job, color: u.color, online: u.online, ...(workspaceRole ? { workspaceRole } : {}) });

const EMPTY_STATS: ProjectStats = { total: 0, done: 0, progress: 0, review: 0, todo: 0, dueThisWeek: 0, dueToday: 0, delayed: 0 };
const toProject = (p: ProjectDto): Project => ({
  id: p.id,
  name: p.name,
  mark: p.mark,
  description: p.description,
  color: p.color,
  start: p.startDate,
  end: p.endDate,
  // full stats come from getDashboard; the switcher only shows the task count
  stats: { ...EMPTY_STATS, total: p.taskCount },
  lastOpenedAt: p.lastOpenedAt ? Date.parse(p.lastOpenedAt) : undefined,
});

/** member rows are addressed by userId, or invitationId for pending invites */
const memberKeys = new Map<string, string>();
const toMember = (m: MemberDto): ProjectMember => {
  memberKeys.set(`${m.projectId}:${m.email}`, m.userId ?? m.invitationId ?? m.email);
  return {
    projectId: m.projectId,
    userId: m.userId,
    email: m.email,
    role: m.role,
    status:
      m.status === 'invited'
        ? { kind: 'invited', sentAt: (m.invitedAt ?? '').slice(0, 10) }
        : m.status === 'vacation' && m.vacationUntil
          ? { kind: 'vacation', until: m.vacationUntil }
          : { kind: 'active' },
    weeklyProgress: m.progress,
    activeTaskCount: m.activeTaskCount,
    isOverloaded: m.isOverloaded,
  };
};

const toChecklist = (c: ChecklistDto, fallbackDue: string): ChecklistItem => ({ id: c.id, text: c.text, done: c.done, due: c.dueDate ?? fallbackDue, assigneeId: c.assigneeId });

export const toTask = (t: TaskDto, checklist: ChecklistDto[] = []): Task => ({
  id: t.id,
  projectId: t.projectId,
  title: t.title,
  label: t.label,
  group: t.group,
  status: t.status,
  priority: t.priority,
  assigneeId: t.assigneeId,
  participantIds: t.participantIds,
  start: t.startDate,
  end: t.endDate,
  ...(t.expectedEndDate && t.expectedEndDate > t.endDate ? { delayedEnd: t.expectedEndDate } : {}),
  dependsOn: t.dependsOn,
  boardOrder: t.boardOrder,
  checklist: checklist.map((c) => toChecklist(c, t.endDate)),
  // loaded on demand by the task detail (listTaskActivity)
  activity: [],
});
const toTaskDetail = (t: TaskDetailDto) => toTask(t, t.checklist);

const relTime = (iso: string) => {
  const diff = (Date.now() - Date.parse(iso)) / 60000;
  if (diff < 1) return '방금';
  if (diff < 60) return `${Math.floor(diff)}분 전`;
  if (diff < 60 * 24) return `${Math.floor(diff / 60)}시간 전`;
  if (diff < 60 * 24 * 7) return `${Math.floor(diff / 1440)}일 전`;
  return iso.slice(5, 10).replace('-', '.');
};
const toActivity = (a: ActivityDto): Activity => ({ id: a.id, userId: a.actorId ?? '', text: a.comment ? a.comment.body : a.text, at: relTime(a.createdAt) });

const getTask = async (taskId: string) => toTaskDetail(await request<TaskDetailDto>(`/tasks/${taskId}`));
const permsUpdatedAt = new Map<string, string | null>();

export const httpApi: Api = {
  /* ---------- auth / me ---------- */
  async login(email: string, password: string, remember = true): Promise<User> {
    const r = await request<{ accessToken: string; user: UserDto }>('/auth/login', { method: 'POST', body: { email, password }, quiet: true });
    tokens.set(r.accessToken, remember);
    return httpApi.getCurrentUser();
  },
  async logout() {
    await request('/auth/logout', { method: 'POST', quiet: true }).catch(() => undefined);
    tokens.set(null);
    return true;
  },
  async getCurrentUser(): Promise<User> {
    const r = await request<{ user: UserDto; workspace: { myRole: 'admin' | 'member' } }>('/me');
    return toUser(r.user, r.workspace.myRole);
  },
  async listUsers() {
    const r = await request<{ items: UserDto[] }>('/users');
    return r.items.map((u) => toUser(u));
  },

  /* ---------- projects ---------- */
  async listProjects() {
    const r = await request<{ items: ProjectDto[] }>('/projects');
    return r.items.map(toProject);
  },
  async createProject(input) {
    const p = await request<ProjectDto>('/projects', {
      method: 'POST',
      body: { name: input.name, description: input.description, startDate: input.start, endDate: input.end, color: input.color, members: input.members },
    });
    return toProject(p);
  },
  async touchProject(projectId: string) {
    await request(`/projects/${projectId}/open`, { method: 'POST', quiet: true }).catch(() => undefined);
    return true;
  },
  async getDashboard(projectId: string): Promise<DashboardData> {
    const o = await request<{ week: { label: string }; stats: ProjectStats; upcomingTasks: TaskDto[] }>(`/projects/${projectId}/overview`);
    return { weekLabel: o.week.label, stats: o.stats, upcomingTaskIds: o.upcomingTasks.map((t) => t.id) };
  },

  /* ---------- members ---------- */
  async listMembers(projectId: string) {
    const r = await request<{ items: MemberDto[] }>(`/projects/${projectId}/members`);
    return r.items.map(toMember);
  },
  /** GET /members: one row per user and project (roles, vacation). Workload and pending invites come from
   *  listMembers(projectId), which AppContext merges in for the current project. */
  async listAllMembers() {
    const r = await request<{ items: WorkspaceMemberDto[] }>('/members');
    return r.items.flatMap((m) =>
      m.projects.map(
        (p): ProjectMember => ({
          projectId: p.projectId,
          userId: m.user.id,
          email: m.user.email,
          role: p.role,
          status: m.status === 'vacation' && m.vacationUntil ? { kind: 'vacation', until: m.vacationUntil } : { kind: 'active' },
        }),
      ),
    );
  },
  async updateMemberRole(projectId: string, email: string, role: Role) {
    const key = memberKeys.get(`${projectId}:${email}`) ?? email;
    const m = await request<MemberDto>(`/projects/${projectId}/members/${encodeURIComponent(key)}`, { method: 'PATCH', body: { role } });
    return toMember(m);
  },
  async getWeeklySchedule(projectId: string): Promise<WeeklySchedule> {
    const r = await request<{ days: { label: string }[]; rows: { userId: string; cells: { taskCount: number | null; vacation: boolean }[] }[] }>(`/projects/${projectId}/schedule/weekly`);
    return { days: r.days.map((d) => d.label), rows: r.rows.map((row) => ({ userId: row.userId, cells: row.cells.map((c) => ({ count: c.taskCount || null, vacation: c.vacation })) })) };
  },

  /* ---------- tasks ---------- */
  async listTasks(projectId: string) {
    const [list, ms] = await Promise.all([
      request<{ items: (TaskDto & { checklist?: ChecklistDto[] })[] }>(`/projects/${projectId}/tasks`, { query: { include: 'checklist' } }),
      request<{ items: MilestoneDto[] }>(`/projects/${projectId}/milestones`).catch(() => ({ items: [] as MilestoneDto[] })),
    ]);
    const tasks = list.items.map((t) => toTask(t, t.checklist ?? []));
    // gantt diamond: after the last task of the milestone's group that ends on or before it
    for (const m of ms.items) {
      const last = tasks.filter((t) => (!m.group || t.group === m.group) && t.end <= m.date).sort((a, b) => b.end.localeCompare(a.end))[0];
      if (last) last.milestoneAfter = m.date;
    }
    return tasks;
  },
  async updateTaskStatus(taskId, status) {
    await request(`/tasks/${taskId}/move`, { method: 'POST', body: { status } });
    return getTask(taskId);
  },
  async toggleChecklistItem(taskId, itemId, done) {
    await request(`/tasks/${taskId}/checklist/${itemId}`, { method: 'PATCH', body: { done } });
    return getTask(taskId);
  },
  async addChecklistItem(taskId, text, assigneeId, due) {
    await request(`/tasks/${taskId}/checklist`, { method: 'POST', body: { text, assigneeId, dueDate: due } });
    return getTask(taskId);
  },
  async listTaskActivity(taskId: string) {
    const r = await request<{ items: ActivityDto[] }>(`/tasks/${taskId}/activities`, { query: { limit: 50 } });
    return r.items.map(toActivity);
  },

  /* ---------- permissions ---------- */
  async getPermissions(projectId: string) {
    const r = await request<{ matrix: PermissionMatrix; updatedAt: string | null }>(`/projects/${projectId}/permissions`);
    permsUpdatedAt.set(projectId, r.updatedAt);
    return r.matrix;
  },
  async savePermissions(projectId: string, matrix: PermissionMatrix) {
    const r = await request<{ matrix: PermissionMatrix; updatedAt: string | null }>(`/projects/${projectId}/permissions`, {
      method: 'PUT',
      body: { matrix, baseUpdatedAt: permsUpdatedAt.get(projectId) ?? null },
    });
    permsUpdatedAt.set(projectId, r.updatedAt);
    return r.matrix;
  },

  /* ---------- search ---------- */
  async searchTasks(projectId, query): Promise<TaskSearchResult> {
    const r = await request<{ mode: TaskSearchResult['mode']; tookMs: number; items: (Omit<TaskSearchItem, 'task'> & { task: TaskDto })[] }>(`/projects/${projectId}/tasks/search`, {
      query: { q: query.q, mode: query.mode, status: query.status, assigneeId: query.assigneeId, limit: query.limit },
      quiet: true,
    });
    return { mode: r.mode, tookMs: r.tookMs, items: r.items.map((i) => ({ ...i, task: toTask(i.task) })) };
  },
  async searchComments(q: string): Promise<CommentHit[]> {
    const r = await request<{ comments?: CommentHit[] }>('/search', { query: { q }, quiet: true });
    return r.comments ?? [];
  },

  /* ---------- 설정 > LLM ---------- */
  getLlmSettings: () => request<LlmSettings>('/settings/llm'),
  async saveLlmSettings(input) {
    const r = await request<LlmSaveResult>('/settings/llm', { method: 'PUT', body: input, quiet: true });
    return { settings: r.settings, reindex: r.reindex };
  },
  testLlm: (input) => request<LlmTestResult>('/settings/llm/test', { method: 'POST', body: input, quiet: true }),
  async listLlmModels(input) {
    const r = await request<{ models: string[] }>('/settings/llm/models', {
      method: 'POST',
      body: { target: input.target, baseUrl: input.baseUrl, ...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}) },
      quiet: true,
    });
    return [...r.models].sort();
  },

  /* ---------- 설정 > 검색 ---------- */
  getSearchSettings: () => request<SearchSettings>('/settings/search'),
  saveSearchSettings: (input) => request<SearchSaveResult>('/settings/search', { method: 'PUT', body: input, quiet: true }),
  testSearch: (input) => request<SearchTestResult>('/settings/search/test', { method: 'POST', body: input, quiet: true }),
  startSearchReindex: () => request<{ jobId: string }>('/settings/search/reindex', { method: 'POST' }),
  getReindexJob: (jobId: string) => request<ReindexJobStatus>(`/settings/search/reindex/${jobId}`, { quiet: true }),

  /* ---------- Agent long-term memory ---------- */
  listMemories: (q) => request<MemoryPage>('/agent/memories', { query: { projectId: q.projectId, scope: q.scope, cursor: q.cursor, limit: q.limit ?? 20 } }),
  searchMemories: (q) => request<MemoryPage>('/agent/memories/search', { query: { q: q.q, projectId: q.projectId, scope: q.scope, limit: Math.min(q.limit ?? 20, 20) } }),
  async getMemoriesByIds(ids: string[]) {
    if (!ids.length) return [];
    const r = await request<MemoryPage>('/agent/memories', { query: { ids: ids.join(',') }, quiet: true });
    return r.items;
  },
  async deleteMemory(id: string) {
    await request(`/agent/memories/${id}`, { method: 'DELETE', quiet: true });
  },
  getAgentSettings: () => request<AgentSettings>('/settings/agent'),
  saveAgentSettings: (input) => request<AgentSettings>('/settings/agent', { method: 'PUT', body: input, quiet: true }),
};
