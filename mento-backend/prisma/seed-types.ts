export type Role = 'admin' | 'manager' | 'member' | 'viewer';
export type TaskStatus = 'todo' | 'progress' | 'review' | 'done';
export type Label = 'plan' | 'design' | 'front' | 'back' | 'qa';
export type Priority = 'high' | 'medium' | 'low';

export interface User {
  id: string;
  name: string;
  email: string;
  job: string;
  color: string;
  online?: boolean;
  /** workspace-level role: only admins create projects and change LLM settings */
  workspaceRole?: 'admin' | 'member';
}

export interface ProjectStats {
  total: number;
  done: number;
  progress: number;
  review: number;
  todo: number;
  dueThisWeek: number;
  dueToday: number;
  delayed: number;
}

export interface Project {
  id: string;
  name: string;
  /** one-character mark shown in the colored square */
  mark: string;
  description?: string;
  color: string;
  start: string; // ISO date
  end: string;
  stats: ProjectStats;
  /** last opened, for the "최근" section */
  lastOpenedAt?: number;
}

export type MemberStatus = { kind: 'active' } | { kind: 'vacation'; until: string } | { kind: 'invited'; sentAt: string };

export interface ProjectMember {
  projectId: string;
  userId: string | null; // null for pending invites
  email: string;
  role: Role;
  status: MemberStatus;
  /** weekly progress shown on the dashboard, 0–100 */
  weeklyProgress?: number;
  /** server value: tasks this member owns in the project that are not done (todo + progress + review) */
  activeTaskCount?: number;
  /** server value: activeTaskCount >= OVERLOAD_THRESHOLD (6) */
  isOverloaded?: boolean;
}

export const OVERLOAD_THRESHOLD = 6;

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
  due: string; // ISO date
  assigneeId: string;
}

export interface Activity {
  id: string;
  userId: string;
  text: string;
  at: string; // human readable
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  label: Label;
  status: TaskStatus;
  assigneeId: string;
  participantIds: string[];
  priority: Priority;
  start: string; // ISO date
  end: string; // planned end
  /** actual/expected end when it slips past `end` */
  delayedEnd?: string;
  checklist: ChecklistItem[];
  dependsOn?: string[];
  milestoneAfter?: string; // ISO date of a milestone diamond drawn after the bar
  activity: Activity[];
  group: 'plan' | 'design' | 'dev' | 'qa';
  /** position inside its kanban column */
  boardOrder?: number;
}

export interface PermissionDef {
  id: string;
  group: string;
  label: string;
}

/** permission id -> role -> allowed */
export type PermissionMatrix = Record<string, Record<Role, boolean>>;

export interface ScheduleCell {
  count: number | null; // null = no task
  vacation?: boolean;
}

export interface WeeklySchedule {
  days: string[]; // labels e.g. "월 7"
  rows: { userId: string; cells: ScheduleCell[] }[];
}

export interface NewProjectInput {
  name: string;
  description: string;
  start: string;
  end: string;
  color: string;
  members: { userId: string; role: Role }[];
}

export interface AgentMessage {
  id: string;
  role: 'agent' | 'user';
  content: string;
  time: string;
  /** optional rich task list attached to an agent reply */
  tasks?: { title: string; assigneeId: string; badge: string }[];
  actions?: string[];
}

/* ---------- 설정 > LLM ---------- */
export type LlmProvider = 'openai' | 'azure' | 'openrouter' | 'ollama' | 'vllm' | 'lmstudio' | 'custom';

export interface LlmChatSettings {
  provider: LlmProvider;
  baseUrl: string | null;
  hasApiKey: boolean;
  apiKeyLast4: string | null;
  model: string | null;
  temperature: number;
  maxTokens: number;
}

export interface LlmEmbeddingSettings {
  sameAsChat: boolean;
  baseUrl: string | null;
  hasApiKey: boolean;
  apiKeyLast4: string | null;
  model: string | null;
  dimension: number | null;
}

export interface LlmSettings {
  chat: LlmChatSettings;
  embedding: LlmEmbeddingSettings;
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
}

/** PUT body. `apiKey`: omitted = keep stored key, '' = delete, string = replace. */
export interface LlmSettingsInput {
  chat: { provider: LlmProvider; baseUrl: string; apiKey?: string; model: string; temperature: number; maxTokens: number };
  embedding: { sameAsChat: boolean; baseUrl: string | null; apiKey?: string; model: string; dimension: number | null };
  baseUpdatedAt: string | null;
}

export interface LlmTestInput {
  target: 'chat' | 'embedding';
  baseUrl: string;
  /** omitted = use the stored key for that target */
  apiKey?: string;
  model: string;
  /** embedding only: use the chat model's address and key */
  sameAsChat?: boolean;
}

export interface LlmTestResult {
  ok: boolean;
  latencyMs: number | null;
  toolCalling: boolean | null;
  dimension: number | null;
  error: { code: string; message: string } | null;
}

export interface LlmSaveResult {
  settings: LlmSettings;
  reindex: { required: boolean; jobId: string | null };
}

/* ---------- 설정 > 검색 (Qdrant hybrid search) ---------- */
export type SearchMode = 'hybrid' | 'semantic' | 'keyword';
export type SearchTokenizer = 'ko_bigram' | 'whitespace';
export type SearchField = 'title' | 'description' | 'checklist' | 'comment';

export interface SearchSettings {
  qdrant: { url: string; hasApiKey: boolean; /** null for non-admins */ apiKeyLast4: string | null; collection: string };
  search: {
    defaultMode: SearchMode;
    sources: { task: boolean; checklist: boolean; comment: boolean };
    tokenizer: SearchTokenizer;
    /** candidates per retriever before RRF, 10–200 */
    candidates: number;
  };
  index: {
    status: 'ready' | 'indexing' | 'error';
    pending: number;
    counts: { task: number; comment: number; total: number };
    collection: string;
    alias: string;
    lastIndexedAt: string | null;
    job: { id: string; processed: number; total: number } | null;
    error?: string | null;
  };
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
}

export interface SearchSettingsInput {
  /** apiKey: omitted = keep, '' = delete, string = replace (same rule as LLM) */
  qdrant: { url: string; apiKey?: string; collection: string };
  search: SearchSettings['search'];
  baseUpdatedAt: string | null;
}

export interface SearchSaveResult {
  settings: SearchSettings;
  reindex: { required: boolean; jobId: string | null };
}

export interface SearchTestInput {
  url: string;
  apiKey?: string;
  collection?: string;
}
export interface SearchTestResult {
  ok: boolean;
  version: string | null;
  latencyMs: number | null;
  error: { code: string; message: string } | null;
}

export interface ReindexJobStatus {
  status: 'queued' | 'running' | 'done' | 'failed';
  processed: number;
  total: number;
}

export interface TaskSearchQuery {
  q: string;
  mode?: SearchMode | 'auto';
  status?: TaskStatus;
  assigneeId?: string;
  limit?: number;
}
export interface TaskSearchMatch {
  field: SearchField;
  snippet: string;
  /** [start, end) offsets into snippet */
  highlights: [number, number][];
  activityId?: string;
}
export interface TaskSearchItem {
  task: Task;
  score: number;
  /** dense = semantic, sparse = keyword (BM25) */
  sources: ('dense' | 'sparse')[];
  matches: TaskSearchMatch[];
}
export interface TaskSearchResult {
  mode: SearchMode;
  tookMs: number;
  items: TaskSearchItem[];
}
