/**
 * Mento API client.
 *
 * Every screen talks to the backend only through `api`. By default it is the real API
 * (httpApi.ts → VITE_API_BASE_URL, default /api/v1 through the Vite proxy). Set VITE_USE_MOCK=true
 * to run against the in-memory mock below (mockData.ts) with no backend.
 */
import * as db from './mockData';
import { httpApi } from './httpApi';
import { USE_MOCK } from './http';
import { delayDays } from '../lib/format';
import { runSearch, taskComments } from './searchMock';
import { OVERLOAD_THRESHOLD } from './types';
import type {
  AgentConversation,
  AgentMemory,
  AgentMessage,
  AgentSettings,
  CommentHit,
  DashboardData,
  Activity,
  MemoryPage,
  MemoryScope,
  ReindexJobStatus,
  SearchMode,
  SearchSaveResult,
  SearchSettings,
  SearchSettingsInput,
  SearchTestInput,
  SearchTestResult,
  TaskSearchQuery,
  TaskSearchResult,
  LlmSaveResult,
  LlmSettings,
  LlmSettingsInput,
  LlmTestInput,
  LlmTestResult,
  NewProjectInput,
  PermissionMatrix,
  Project,
  ProjectMember,
  Role,
  Task,
  TaskStatus,
  User,
  WeeklySchedule,
} from './types';

const LATENCY = 120;
const clone = <T,>(v: T): T => structuredClone(v);
const delay = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(clone(v)), LATENCY));

// mutable in-memory state
const state = {
  users: clone(db.users),
  projects: clone(db.projects),
  members: clone(db.members),
  tasks: clone(db.tasks),
  permissions: {} as Record<string, PermissionMatrix>,
};

/* ---- workload: activeTaskCount = owned tasks that are not done (todo+progress+review), overloaded at >= 6.
   The sample only seeds a few tasks per project, so the seeded count (matching the mockups) is kept as a
   baseline for tasks outside the sample and the sampled tasks are counted live on top of it. ---- */
const ownedOpen = (projectId: string, userId: string | null) =>
  userId ? state.tasks.filter((t) => t.projectId === projectId && t.assigneeId === userId && t.status !== 'done').length : 0;
const workloadBase = new Map(state.members.map((m) => [`${m.projectId}:${m.email}`, Math.max(0, (m.activeTaskCount ?? 0) - ownedOpen(m.projectId, m.userId))]));
const withWorkload = (m: ProjectMember): ProjectMember => {
  if (!m.userId) return m;
  const activeTaskCount = (workloadBase.get(`${m.projectId}:${m.email}`) ?? 0) + ownedOpen(m.projectId, m.userId);
  return { ...m, activeTaskCount, isOverloaded: activeTaskCount >= OVERLOAD_THRESHOLD };
};

/* ---- LLM settings mock "server": raw keys stay here, responses only carry the last 4 chars ---- */
const llmStore = {
  chat: {
    provider: 'custom' as LlmSettings['chat']['provider'],
    baseUrl: 'https://api.openai.com/v1' as string | null,
    apiKey: 'sk-proj-mock0000000000003f9a' as string | null,
    model: 'gpt-4o-mini' as string | null,
    temperature: 0.2,
    maxTokens: 4096,
  },
  embedding: {
    sameAsChat: false,
    baseUrl: 'http://localhost:11434/v1' as string | null,
    apiKey: null as string | null,
    model: 'bge-m3' as string | null,
    dimension: 1024 as number | null,
  },
  updatedAt: '2026-12-05T18:20:00+09:00' as string | null,
  updatedBy: { id: 'u1', name: '김하늘' } as LlmSettings['updatedBy'],
};
// dev aid: open the app with ?mockLlm=empty to start with no chat model configured
if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('mockLlm') === 'empty') {
  Object.assign(llmStore.chat, { baseUrl: null, apiKey: null, model: null });
}

const last4 = (k: string | null) => (k ? k.slice(-4) : null);
const toLlmSettings = (asAdmin: boolean): LlmSettings => ({
  chat: {
    provider: llmStore.chat.provider,
    baseUrl: llmStore.chat.baseUrl,
    hasApiKey: !!llmStore.chat.apiKey,
    apiKeyLast4: asAdmin ? last4(llmStore.chat.apiKey) : null,
    model: llmStore.chat.model,
    temperature: llmStore.chat.temperature,
    maxTokens: llmStore.chat.maxTokens,
  },
  embedding: {
    sameAsChat: llmStore.embedding.sameAsChat,
    baseUrl: llmStore.embedding.sameAsChat ? null : llmStore.embedding.baseUrl,
    hasApiKey: !llmStore.embedding.sameAsChat && !!llmStore.embedding.apiKey,
    apiKeyLast4: asAdmin && !llmStore.embedding.sameAsChat ? last4(llmStore.embedding.apiKey) : null,
    model: llmStore.embedding.model,
    dimension: llmStore.embedding.dimension,
  },
  updatedAt: llmStore.updatedAt,
  updatedBy: llmStore.updatedBy,
});

const isHttpUrl = (u: string) => /^https?:\/\/[^\s/]+/i.test(u.trim());
const EMBED_DIMS: Record<string, number> = {
  'bge-m3': 1024,
  'nomic-embed-text': 768,
  'mxbai-embed-large': 1024,
  'text-embedding-3-small': 1536,
  'text-embedding-3-large': 3072,
  'text-embedding-ada-002': 1536,
};
const mockModels = (baseUrl: string, target: 'chat' | 'embedding') => {
  const local = /localhost|127\.0\.0\.1/.test(baseUrl);
  if (/openai\.com/.test(baseUrl))
    return target === 'chat' ? ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini', 'o3-mini'] : ['text-embedding-3-large', 'text-embedding-3-small'];
  if (/openrouter/.test(baseUrl)) return ['anthropic/claude-sonnet-5.5', 'google/gemini-2.5-flash', 'meta-llama/llama-3.3-70b-instruct', 'openai/gpt-4o-mini'];
  if (local) return target === 'chat' ? ['llama3.1:8b', 'qwen2.5:7b-instruct', 'gemma2:9b'] : ['bge-m3', 'mxbai-embed-large', 'nomic-embed-text'];
  return ['default-model'];
};

/** Simulates calling {baseUrl}/chat/completions or /embeddings. */
function mockProbe(input: LlmTestInput, storedKey: string | null): LlmTestResult {
  const fail = (code: string, message: string): LlmTestResult => ({ ok: false, latencyMs: null, toolCalling: null, dimension: null, error: { code, message } });
  const url = input.baseUrl.trim();
  const key = input.apiKey ?? storedKey ?? '';
  if (!isHttpUrl(url)) return fail('INVALID_URL', 'Base URL은 http:// 또는 https:// 로 시작해야 해요');
  if (/fail|invalid|example\.invalid/.test(url)) return fail('NETWORK', '서버에 연결할 수 없어요 (ECONNREFUSED)');
  if (!input.model.trim()) return fail('UPSTREAM_404', '모델 ID를 입력하세요');
  const needsKey = !/localhost|127\.0\.0\.1/.test(url);
  if (needsKey && !key) return fail('UPSTREAM_401', 'API 키가 필요해요');
  if (needsKey && /openai\.com/.test(url) && !key.startsWith('sk-')) return fail('UPSTREAM_401', 'API 키가 올바르지 않아요 (401 Unauthorized)');
  const known = mockModels(url, input.target);
  if (/openai\.com/.test(url) && !known.includes(input.model.trim())) return fail('UPSTREAM_404', `모델 '${input.model.trim()}'을 찾을 수 없어요 (404)`);
  const latencyMs = input.target === 'chat' ? 600 + Math.round(Math.random() * 400) : 80 + Math.round(Math.random() * 120);
  return {
    ok: true,
    latencyMs,
    toolCalling: input.target === 'chat' ? !/gemma/.test(input.model) : null,
    dimension: input.target === 'embedding' ? EMBED_DIMS[input.model.trim()] ?? 768 : null,
    error: null,
  };
}

/* ---- 설정 > 검색 mock "server" (Qdrant). Raw key stays here; responses carry only the last 4 chars. ---- */
const searchStore = {
  qdrant: { url: 'http://localhost:6333', apiKey: null as string | null, collection: 'mento_tasks' },
  search: { defaultMode: 'hybrid' as SearchMode, sources: { task: true, checklist: true, comment: true }, tokenizer: 'ko_bigram' as SearchSettings['search']['tokenizer'], candidates: 50 },
  index: { version: 1, counts: { task: 127, comment: 342 }, sparseOnly: 0, lastIndexedAt: '2026-12-06T10:12:00+09:00' as string | null },
  updatedAt: '2026-12-06T09:40:00+09:00' as string | null,
  updatedBy: { id: 'u1', name: '김하늘' } as { id: string; name: string } | null,
};
/** reindex jobs advance with wall-clock time so polling shows progress (≈5s for the whole collection) */
const reindexJobs = new Map<string, { startedAt: number; total: number; durationMs: number }>();
let activeJobId: string | null = null;
const jobProgress = (id: string): ReindexJobStatus | null => {
  const j = reindexJobs.get(id);
  if (!j) return null;
  const ratio = Math.min(1, (Date.now() - j.startedAt) / j.durationMs);
  const processed = Math.round(j.total * ratio);
  if (ratio >= 1 && activeJobId === id) {
    // new collection is complete: move the alias and refresh counts
    activeJobId = null;
    searchStore.index.version += 1;
    searchStore.index.counts = { task: 127, comment: searchStore.search.sources.comment ? 342 : 0 };
    searchStore.index.sparseOnly = llmStore.embedding.model ? 0 : searchStore.index.counts.task + searchStore.index.counts.comment;
    searchStore.index.lastIndexedAt = new Date().toISOString();
  }
  return { status: ratio >= 1 ? 'done' : ratio === 0 ? 'queued' : 'running', processed, total: j.total };
};
const startReindex = () => {
  const id = `job_${Date.now()}`;
  const total = searchStore.index.counts.task + (searchStore.search.sources.comment ? 342 : 0);
  reindexJobs.set(id, { startedAt: Date.now(), total, durationMs: 5000 });
  activeJobId = id;
  return id;
};
const toSearchSettings = (asAdmin: boolean): SearchSettings => {
  const job = activeJobId ? jobProgress(activeJobId) : null;
  const running = activeJobId && job && job.status !== 'done';
  const v = searchStore.index.version;
  const c = searchStore.index.counts;
  return {
    qdrant: {
      url: searchStore.qdrant.url,
      hasApiKey: !!searchStore.qdrant.apiKey,
      apiKeyLast4: asAdmin && searchStore.qdrant.apiKey ? searchStore.qdrant.apiKey.slice(-4) : null,
      collection: searchStore.qdrant.collection,
    },
    search: clone(searchStore.search),
    index: {
      status: running ? 'indexing' : 'ready',
      pending: 0,
      counts: { task: c.task, comment: c.comment, total: c.task + c.comment, sparseOnly: searchStore.index.sparseOnly },
      collection: `${searchStore.qdrant.collection}_v${v}`,
      alias: searchStore.qdrant.collection,
      lastIndexedAt: searchStore.index.lastIndexedAt,
      job: running && job ? { id: activeJobId!, processed: job.processed, total: job.total } : null,
      error: null,
    },
    updatedAt: searchStore.updatedAt,
    updatedBy: searchStore.updatedBy,
  };
};
function mockQdrantProbe(input: SearchTestInput): SearchTestResult {
  const fail = (code: string, message: string): SearchTestResult => ({ ok: false, version: null, latencyMs: null, error: { code, message } });
  const url = input.url.trim();
  if (!isHttpUrl(url)) return fail('INVALID_URL', 'URL은 http:// 또는 https:// 로 시작해야 해요');
  if (/fail|invalid/.test(url)) return fail('NETWORK', 'Qdrant에 연결할 수 없어요 (ECONNREFUSED)');
  const key = input.apiKey ?? searchStore.qdrant.apiKey ?? '';
  if (!/localhost|127\.0\.0\.1/.test(url) && !key) return fail('UNAUTHORIZED', 'API 키가 필요해요 (401 Unauthorized)');
  return { ok: true, version: 'v1.15', latencyMs: 8 + Math.round(Math.random() * 8), error: null };
}

/* ---- Agent conversations mock "server": per user, per project ---- */
type StoredConversation = AgentConversation & { userId: string };
const convStore: StoredConversation[] = [];
const convMessages: Record<string, AgentMessage[]> = {};
const seededConv = new Set<string>();
const OLD_CONVERSATIONS: { id: string; title: string; at: string; answer: string }[] = [
  { id: 'c1', title: '지연된 task 알려줘', at: '2026-12-05T11:02:00+09:00', answer: '지연된 task는 2건이에요. 앞으로는 표로 정리하고 담당자를 함께 보여 드릴게요.' },
  { id: 'c2', title: '릴리즈 일정 맞출 수 있어?', at: '2026-12-05T15:20:00+09:00', answer: '후속 작업을 하루씩 미루면 릴리즈 마일스톤 12.14는 지킬 수 있어요. 12.14로 고정해 둘게요.' },
  { id: 'c3', title: '박민수 일정 조정해줘', at: '2026-12-05T17:40:00+09:00', answer: '박민수 님은 1월까지 결제 API를 담당해요. API 연동 마감을 12.06으로 조정했어요.' },
  { id: 'c4', title: '알림 너무 많아', at: '2026-12-04T09:10:00+09:00', answer: '지연 알림은 매일 오전 9시에 한 번만 모아서 보내 드릴게요.' },
  { id: 'c5', title: '이번 주 팀 일정 어때?', at: '2026-12-03T10:30:00+09:00', answer: '이지은 님이 12.08까지 휴가예요. QA 시나리오 작성이 하루 밀릴 수 있어요.' },
  { id: 'c6', title: '간트 보기 바꿔줘', at: '2026-11-28T14:00:00+09:00', answer: '간트를 주 단위로 보여 드릴게요.' },
  { id: 'c7', title: '디자인 리뷰 언제야?', at: '2026-11-25T16:05:00+09:00', answer: '디자인 리뷰는 매주 목요일 오후에 진행해요.' },
];
const agentNowTime = (iso: string) => {
  const d = new Date(iso);
  const h = d.getHours();
  return `${h < 12 ? '오전' : '오후'} ${((h + 11) % 12) + 1}:${String(d.getMinutes()).padStart(2, '0')}`;
};
function ensureConversations(projectId: string, userId: string) {
  const key = `${userId}:${projectId}`;
  if (seededConv.has(key)) return;
  seededConv.add(key);
  const tasks = state.tasks.filter((t) => t.projectId === projectId);
  const delayed = tasks.filter((t) => delayDays(t) > 0 && t.status !== 'done');
  const cid = `c0-${userId}-${projectId}`;
  convStore.push({ id: cid, userId, projectId, title: tasks.length ? '이번 주 지연된 task' : '새 대화', lastMessageAt: '2026-12-06T10:13:00+09:00' });
  convMessages[cid] = !tasks.length
    ? [{ id: `${cid}-g1`, role: 'agent', content: '안녕하세요! 일정 관리를 도와드릴게요. 아직 이 프로젝트에 Task가 없어요.', time: '오전 10:12' }]
    : [
        { id: `${cid}-g1`, role: 'agent', content: '안녕하세요! 일정 관리를 도와드릴게요.', time: '오전 10:12' },
        { id: `${cid}-g2`, role: 'user', content: '이번 주 지연된 task 알려줘', time: '오전 10:13' },
        {
          id: `${cid}-g3`, role: 'agent', time: '오전 10:13',
          content: delayed.length ? `지연된 task가 ${delayed.length}건 있어요.` : '지연된 task가 없어요.',
          tasks: delayed.map((t) => ({ title: t.title, assigneeId: t.assigneeId, badge: `D+${delayDays(t)}` })),
          actions: delayed.length
            ? [
                { id: `act:notify_assignees:seed-${cid}`, type: 'notify_assignees', label: '담당자에게 알림', status: 'pending' },
                { id: `act:propose_reschedule:seed-${cid}`, type: 'propose_reschedule', label: '일정 조정 제안', status: 'pending' },
              ]
            : undefined,
        },
      ];
  // the memory sources below come from 김하늘's earlier conversations in 모바일 앱 리뉴얼
  if (userId === 'u1' && projectId === 'p1') {
    for (const c of OLD_CONVERSATIONS) {
      convStore.push({ id: c.id, userId, projectId, title: c.title, lastMessageAt: c.at });
      convMessages[c.id] = [
        { id: `${c.id}-u`, role: 'user', content: c.title, time: agentNowTime(c.at) },
        { id: `${c.id}-a`, role: 'agent', content: c.answer, time: agentNowTime(c.at) },
      ];
    }
    // a long one, to exercise "scroll up for older messages" (30 per page)
    const topics = ['로그인', '결제', '알림', '대시보드', 'QA', '디자인 시스템', '온보딩', 'DB', '배포', '회귀 테스트', '푸시', 'API 문서'];
    convStore.push({ id: 'c8', userId, projectId, title: '스프린트 회고 정리', lastMessageAt: '2026-11-21T18:30:00+09:00' });
    convMessages.c8 = Array.from({ length: 44 }, (_, i) => {
      const t = topics[Math.floor(i / 2) % topics.length];
      return i % 2 === 0
        ? { id: `c8-${i}`, role: 'user' as const, content: `${i / 2 + 1}. ${t} 작업은 이번 스프린트에서 어땠어?`, time: '오후 5:' + String(10 + Math.floor(i / 2)).padStart(2, '0') }
        : { id: `c8-${i}`, role: 'agent' as const, content: `${t}: 계획 대비 ${60 + ((i * 7) % 40)}% 진행했고, 다음 스프린트로 넘길 항목이 ${i % 3}건 있어요.`, time: '오후 5:' + String(10 + Math.floor(i / 2)).padStart(2, '0') };
    });
  }
}
const ownConversation = (cid: string, userId: string) => {
  const c = convStore.find((x) => x.id === cid);
  if (!c) throw Object.assign(new Error('대화를 찾을 수 없어요'), { code: 'NOT_FOUND' });
  if (c.userId !== userId) throw Object.assign(new Error('다른 사람의 대화는 열 수 없어요'), { code: 'FORBIDDEN' });
  return c;
};
const publicConv = ({ userId: _u, ...c }: StoredConversation): AgentConversation => c;

/* ---- Agent long-term memory mock "server" ---- */
type StoredMemory = Omit<AgentMemory, 'canDelete'> & { ownerUserId: string | null };
const mem = (id: string, scope: MemoryScope, kind: AgentMemory['kind'], text: string, convId: string, lastUsedAt: string): StoredMemory => {
  const c = OLD_CONVERSATIONS.find((x) => x.id === convId)!;
  return {
    id, scope, kind, text,
    projectId: 'p1',
    ownerUserId: scope === 'user' ? 'u1' : null,
    source: { conversationId: c.id, conversationTitle: c.title, messageId: `${c.id}-u`, createdAt: c.at },
    createdAt: c.at,
    lastUsedAt,
  };
};
let memoryStore: StoredMemory[] = [
  mem('m1', 'user', 'preference', '답변은 표로 정리하고 담당자를 꼭 함께 보여 주세요', 'c1', '2026-12-06'),
  mem('m2', 'project', 'decision', '릴리즈 마일스톤은 12.14로 고정', 'c2', '2026-12-06'),
  mem('m3', 'project', 'fact', '박민수는 1월까지 결제 API를 담당', 'c3', '2026-12-05'),
  mem('m4', 'user', 'preference', '지연 알림은 오전 9시에 한 번만 받고 싶어 함', 'c4', '2026-12-04'),
  mem('m5', 'project', 'fact', '이지은은 12.08까지 휴가', 'c5', '2026-12-03'),
  mem('m6', 'user', 'preference', '간트는 주 단위로 보는 걸 선호', 'c6', '2026-11-28'),
  mem('m7', 'project', 'decision', '디자인 리뷰는 매주 목요일 오후에 진행', 'c7', '2026-11-25'),
];
const agentSettings: AgentSettings = { memoryEnabled: true, updatedAt: '2026-12-01T09:00:00+09:00', updatedBy: { id: 'u1', name: '김하늘' } };
const roleIn = (projectId: string, userId: string) => state.members.find((m) => m.projectId === projectId && m.userId === userId)?.role;
const memCanDelete = (m: StoredMemory, userId: string) => {
  if (m.scope === 'user') return m.ownerUserId === userId;
  const role = roleIn(m.projectId ?? '', userId);
  const matrix = state.permissions[m.projectId ?? ''] ?? db.defaultPermissions;
  return !!role && !!matrix['task.editAll']?.[role];
};
const visibleMemories = (projectId: string, userId: string) =>
  memoryStore
    .filter((m) => (m.scope === 'user' ? m.ownerUserId === userId : m.projectId === projectId))
    // last used first; ties keep the store order (newest-learned memories are unshifted)
    .sort((a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? ''));
const toMemory = (m: StoredMemory, userId: string): AgentMemory => {
  const { ownerUserId: _o, ...rest } = m;
  const mine = convStore.some((c) => c.id === m.source.conversationId && c.userId === userId) || (userId === 'u1' && OLD_CONVERSATIONS.some((c) => c.id === m.source.conversationId));
  const source = mine ? m.source : { conversationId: null, conversationTitle: null, messageId: null, createdAt: m.source.createdAt };
  return { ...rest, source, canDelete: memCanDelete(m, userId) };
};
const memCounts = (list: StoredMemory[]) => ({ all: list.length, user: list.filter((m) => m.scope === 'user').length, project: list.filter((m) => m.scope === 'project').length });
/** which memories the mock Agent "used" for a message */
function pickMemories(text: string, projectId: string, userId: string): string[] {
  if (!agentSettings.memoryEnabled) return [];
  const t = text.replace(/\s/g, '');
  const want: string[] = [];
  if (/지연|task|현황|진행/.test(t)) want.push('m1');
  if (/알림/.test(t)) want.push('m4');
  if (/조정|제안|일정|릴리즈|마일스톤/.test(t)) want.push('m2', 'm3');
  if (/휴가|팀/.test(t)) want.push('m5');
  const vis = new Set(visibleMemories(projectId, userId).map((m) => m.id));
  return [...new Set(want)].filter((id) => vis.has(id));
}

const findTask = (id: string) => {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) throw new Error(`task ${id} not found`);
  return t;
};

export const mockApi = {
  async login(email: string, password: string, _remember = true): Promise<User> {
    const u = state.users.find((x) => x.email === email.trim().toLowerCase());
    if (!u || password.length < 4) {
      await delay(null);
      throw new Error('이메일 또는 비밀번호가 올바르지 않아요');
    }
    return delay(u);
  },

  /** POST /auth/logout */
  logout: () => delay(true),

  /** In the real API the user comes from the token; the mock takes the signed-in user id. */
  getCurrentUser: (userId: string = db.CURRENT_USER_ID) => delay(state.users.find((u) => u.id === userId) ?? state.users[0]),
  listUsers: () => delay(state.users),

  listProjects: () => delay(state.projects),

  async createProject(input: NewProjectInput): Promise<Project> {
    const id = `p${Date.now()}`;
    const project: Project = {
      id,
      name: input.name,
      mark: input.name.trim()[0] ?? '?',
      description: input.description,
      color: input.color,
      start: input.start,
      end: input.end,
      stats: { total: 0, done: 0, progress: 0, review: 0, todo: 0, dueThisWeek: 0, dueToday: 0, delayed: 0 },
      lastOpenedAt: Date.now(),
    };
    state.projects.push(project);
    for (const m of input.members) {
      const u = state.users.find((x) => x.id === m.userId)!;
      state.members.push({ projectId: id, userId: u.id, email: u.email, role: m.role, status: { kind: 'active' }, weeklyProgress: 0 });
    }
    return delay(project);
  },

  async touchProject(projectId: string) {
    const p = state.projects.find((x) => x.id === projectId);
    if (p) p.lastOpenedAt = Date.now();
    return delay(true);
  },

  listMembers: (projectId: string) => delay(state.members.filter((m) => m.projectId === projectId).map(withWorkload)),
  listAllMembers: () => delay(state.members.map(withWorkload)),

  async updateMemberRole(projectId: string, email: string, role: Role): Promise<ProjectMember> {
    const m = state.members.find((x) => x.projectId === projectId && x.email === email);
    if (!m) throw new Error('member not found');
    m.role = role;
    return delay(m);
  },

  listTasks: (projectId: string) => delay(state.tasks.filter((t) => t.projectId === projectId)),

  async updateTaskStatus(taskId: string, status: TaskStatus): Promise<Task> {
    const t = findTask(taskId);
    t.status = status;
    return delay(t);
  },

  async toggleChecklistItem(taskId: string, itemId: string, done: boolean): Promise<Task> {
    const t = findTask(taskId);
    const item = t.checklist.find((c) => c.id === itemId);
    if (item) item.done = done;
    return delay(t);
  },

  async addChecklistItem(taskId: string, text: string, assigneeId: string, due: string): Promise<Task> {
    const t = findTask(taskId);
    t.checklist.push({ id: `c${Date.now()}`, text, done: false, due, assigneeId });
    return delay(t);
  },

  async getPermissions(projectId: string): Promise<PermissionMatrix> {
    state.permissions[projectId] ??= clone(db.defaultPermissions);
    return delay(state.permissions[projectId]);
  },

  async savePermissions(projectId: string, matrix: PermissionMatrix): Promise<PermissionMatrix> {
    // admin is fixed: always allowed
    for (const k of Object.keys(matrix)) matrix[k].admin = true;
    state.permissions[projectId] = clone(matrix);
    return delay(matrix);
  },

  getWeeklySchedule: (_projectId: string): Promise<WeeklySchedule> => delay(db.weeklySchedule),

  /** GET /projects/{id}/overview: stats + tasks that are delayed or due within 3 days */
  async getDashboard(projectId: string): Promise<DashboardData> {
    const p = state.projects.find((x) => x.id === projectId);
    const ts = state.tasks.filter((t) => t.projectId === projectId);
    const rank = { progress: 0, review: 1, todo: 2, done: 3 } as const;
    const upcoming = ts
      .filter((t) => t.status === 'progress' || t.status === 'review')
      .sort((a, b) => rank[a.status] - rank[b.status] || Number(delayDays(a) > 0) - Number(delayDays(b) > 0) || delayDays(b) - delayDays(a))
      .slice(0, 4);
    return delay({ weekLabel: '12월 1주차', stats: p!.stats, upcomingTaskIds: upcoming.map((t) => t.id) });
  },

  /** GET /tasks/{id}/activities */
  listTaskActivity: (taskId: string): Promise<Activity[]> => delay(findTask(taskId).activity),

  /** GET /search?q= → comments[] (tasks and users come from the project search and member list) */
  async searchComments(q: string): Promise<CommentHit[]> {
    const term = q.trim().toLowerCase();
    const out: CommentHit[] = [];
    for (const [taskId, list] of Object.entries(taskComments)) {
      const t = state.tasks.find((x) => x.id === taskId);
      if (!t) continue;
      for (const c of list) if (term && c.text.toLowerCase().includes(term)) out.push({ id: c.id, taskId, projectId: t.projectId, taskTitle: t.title, body: c.text, actorId: c.userId, createdAt: '2026-12-05T10:00:00+09:00' });
    }
    return delay(out.slice(0, 5));
  },

  /* ---------- 설정 > LLM ---------- */
  /** GET /settings/llm. Non-admins get no key hint (asAdmin comes from the token server-side). */
  getLlmSettings: (asAdmin: boolean) => delay(toLlmSettings(asAdmin)),

  /** PUT /settings/llm */
  async saveLlmSettings(input: LlmSettingsInput, by: { id: string; name: string }): Promise<LlmSaveResult> {
    const errors: { field: string; reason: string }[] = [];
    if (!isHttpUrl(input.chat.baseUrl)) errors.push({ field: 'chat.baseUrl', reason: 'INVALID_URL' });
    if (!input.chat.model.trim()) errors.push({ field: 'chat.model', reason: 'REQUIRED' });
    if (!input.embedding.sameAsChat && !isHttpUrl(input.embedding.baseUrl ?? '')) errors.push({ field: 'embedding.baseUrl', reason: 'INVALID_URL' });
    if (!input.embedding.model.trim()) errors.push({ field: 'embedding.model', reason: 'REQUIRED' });
    if (errors.length) {
      await delay(null);
      throw Object.assign(new Error('입력값을 확인하세요'), { code: 'VALIDATION_ERROR', details: errors });
    }
    if (input.baseUpdatedAt !== llmStore.updatedAt) {
      await delay(null);
      throw Object.assign(new Error('다른 관리자가 먼저 저장했어요. 새로고침 후 다시 시도하세요'), { code: 'CONFLICT' });
    }
    const reindexRequired = input.embedding.model.trim() !== llmStore.embedding.model || input.embedding.dimension !== llmStore.embedding.dimension;
    const applyKey = (current: string | null, next: string | undefined) => (next === undefined ? current : next === '' ? null : next);
    Object.assign(llmStore.chat, {
      provider: input.chat.provider,
      baseUrl: input.chat.baseUrl.trim().replace(/\/+$/, ''),
      apiKey: applyKey(llmStore.chat.apiKey, input.chat.apiKey),
      model: input.chat.model.trim(),
      temperature: input.chat.temperature,
      maxTokens: input.chat.maxTokens,
    });
    Object.assign(llmStore.embedding, {
      sameAsChat: input.embedding.sameAsChat,
      baseUrl: input.embedding.sameAsChat ? null : (input.embedding.baseUrl ?? '').trim().replace(/\/+$/, ''),
      apiKey: input.embedding.sameAsChat ? null : applyKey(llmStore.embedding.apiKey, input.embedding.apiKey),
      model: input.embedding.model.trim(),
      dimension: input.embedding.dimension,
    });
    llmStore.updatedAt = new Date().toISOString();
    llmStore.updatedBy = by;
    return delay({ settings: toLlmSettings(true), reindex: { required: reindexRequired, jobId: reindexRequired ? `job_${Date.now()}` : null } });
  },

  /** POST /settings/llm/test (unsaved values; apiKey omitted = stored key) */
  async testLlm(input: LlmTestInput): Promise<LlmTestResult> {
    const stored = input.target === 'chat' || input.sameAsChat ? llmStore.chat.apiKey : llmStore.embedding.apiKey;
    const result = mockProbe(input, stored);
    await new Promise((r) => setTimeout(r, result.ok ? Math.min(result.latencyMs ?? 300, 900) : 700));
    return result;
  },

  /** POST /settings/llm/models → { models } from {baseUrl}/models */
  async listLlmModels(input: Omit<LlmTestInput, 'model'>): Promise<string[]> {
    const probe = mockProbe({ ...input, model: 'probe' }, input.target === 'chat' || input.sameAsChat ? llmStore.chat.apiKey : llmStore.embedding.apiKey);
    await new Promise((r) => setTimeout(r, 500));
    if (!probe.ok && probe.error?.code !== 'UPSTREAM_404') throw Object.assign(new Error(probe.error!.message), { code: probe.error!.code });
    return [...mockModels(input.baseUrl, input.target)].sort();
  },
  /* ---------- 설정 > 검색 ---------- */
  /** GET /settings/search */
  getSearchSettings: (asAdmin: boolean) => delay(toSearchSettings(asAdmin)),

  /** PUT /settings/search. Changing sources or tokenizer starts a reindex job. */
  async saveSearchSettings(input: SearchSettingsInput, by: { id: string; name: string }): Promise<SearchSaveResult> {
    const errors: { field: string; reason: string }[] = [];
    if (!isHttpUrl(input.qdrant.url)) errors.push({ field: 'qdrant.url', reason: 'INVALID_URL' });
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(input.qdrant.collection.trim())) errors.push({ field: 'qdrant.collection', reason: 'INVALID' });
    const n = input.search.candidates;
    if (!Number.isInteger(n) || n < 10 || n > 200) errors.push({ field: 'search.candidates', reason: 'OUT_OF_RANGE' });
    const src = input.search.sources;
    if (!src.task && !src.checklist && !src.comment) errors.push({ field: 'search.sources', reason: 'REQUIRED' });
    if (errors.length) {
      await delay(null);
      throw Object.assign(new Error('입력값을 확인하세요'), { code: 'VALIDATION_ERROR', details: errors });
    }
    if (input.baseUpdatedAt !== searchStore.updatedAt) {
      await delay(null);
      throw Object.assign(new Error('다른 관리자가 먼저 저장했어요. 새로고침 후 다시 시도하세요'), { code: 'CONFLICT' });
    }
    const prev = searchStore.search;
    const required =
      prev.tokenizer !== input.search.tokenizer ||
      prev.sources.task !== src.task ||
      prev.sources.checklist !== src.checklist ||
      prev.sources.comment !== src.comment ||
      searchStore.qdrant.collection !== input.qdrant.collection.trim();
    const k = input.qdrant.apiKey;
    searchStore.qdrant = {
      url: input.qdrant.url.trim().replace(/\/+$/, ''),
      apiKey: k === undefined ? searchStore.qdrant.apiKey : k === '' ? null : k,
      collection: input.qdrant.collection.trim(),
    };
    searchStore.search = clone(input.search);
    searchStore.updatedAt = new Date().toISOString();
    searchStore.updatedBy = by;
    const jobId = required ? startReindex() : null;
    return delay({ settings: toSearchSettings(true), reindex: { required, jobId } });
  },

  /** POST /settings/search/test (unsaved values; apiKey omitted = stored key) */
  async testSearch(input: SearchTestInput): Promise<SearchTestResult> {
    const r = mockQdrantProbe(input);
    await new Promise((res) => setTimeout(res, r.ok ? 450 : 700));
    return r;
  },

  /** POST /settings/search/reindex → { jobId } */
  async startSearchReindex(): Promise<{ jobId: string }> {
    return delay({ jobId: activeJobId ?? startReindex() });
  },

  /** GET /settings/search/reindex/{jobId} */
  async getReindexJob(jobId: string): Promise<ReindexJobStatus> {
    const p = jobProgress(jobId);
    if (!p) throw Object.assign(new Error('작업을 찾을 수 없어요'), { code: 'NOT_FOUND' });
    return delay(p);
  },

  /** GET /projects/{id}/tasks/search?q=&mode=auto&status=&assigneeId=&limit=10 */
  async searchTasks(projectId: string, query: TaskSearchQuery): Promise<TaskSearchResult> {
    const q = query.q.trim();
    const cfg = searchStore.search;
    const semanticReady = !!llmStore.embedding.model;
    let mode: SearchMode = !query.mode || query.mode === 'auto' ? cfg.defaultMode : query.mode;
    if (!semanticReady && mode !== 'keyword') mode = 'keyword';
    const pool = state.tasks.filter(
      (t) => t.projectId === projectId && (!query.status || t.status === query.status) && (!query.assigneeId || t.assigneeId === query.assigneeId),
    );
    const items = q ? runSearch(pool, q, { mode, tokenizer: cfg.tokenizer, sources: cfg.sources, candidates: cfg.candidates, limit: query.limit ?? 10 }) : [];
    const tookMs = mode === 'keyword' ? 8 + Math.round(Math.random() * 10) : mode === 'semantic' ? 24 + Math.round(Math.random() * 20) : 30 + Math.round(Math.random() * 16);
    return delay({ mode, tookMs, items });
  },
  /* ---------- Agent conversations (spec §13) ---------- */
  /** GET /projects/{id}/agent/conversations: mine, most recent first */
  async listConversations(projectId: string, userId: string): Promise<AgentConversation[]> {
    ensureConversations(projectId, userId);
    return delay(convStore.filter((c) => c.projectId === projectId && c.userId === userId).sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt)).map(publicConv));
  },
  /** POST /projects/{id}/agent/conversations */
  async createConversation(projectId: string, userId: string): Promise<AgentConversation> {
    const c: StoredConversation = { id: `c${Date.now()}`, userId, projectId, title: '새 대화', lastMessageAt: new Date().toISOString() };
    convStore.push(c);
    convMessages[c.id] = [];
    return delay(publicConv(c));
  },
  /** GET /agent/conversations/{cid} (to open a memory's source conversation) */
  async getConversation(cid: string, userId: string): Promise<AgentConversation> {
    // memory sources point at 김하늘's seeded conversations: make sure they exist before the owner check
    ensureConversations('p1', 'u1');
    ensureConversations('p1', userId);
    try {
      return delay(publicConv(ownConversation(cid, userId)));
    } catch (e) {
      await delay(null);
      throw e;
    }
  },
  /** GET /projects/{id}/agent/conversations/{cid}/messages?cursor=&limit=30 (oldest → newest within the page) */
  async listConversationMessages(cid: string, userId: string, cursor?: string | null, limit = 30): Promise<{ items: AgentMessage[]; nextCursor: string | null }> {
    ownConversation(cid, userId);
    const all = convMessages[cid] ?? [];
    const end = cursor ? Number(cursor) : all.length;
    const start = Math.max(0, end - limit);
    return delay({ items: all.slice(start, end), nextCursor: start > 0 ? String(start) : null });
  },
  /** mock-only: what the Agent service does server-side while streaming (store turns, title, used memories) */
  async _recordTurn(cid: string, userId: string, turn: AgentMessage[]): Promise<{ title: string }> {
    const c = ownConversation(cid, userId);
    convMessages[cid] = [...(convMessages[cid] ?? []), ...turn];
    const firstUser = turn.find((m) => m.role === 'user');
    if (c.title === '새 대화' && firstUser) c.title = firstUser.content.slice(0, 24);
    c.lastMessageAt = new Date().toISOString();
    return { title: c.title };
  },
  _pickMemories: (text: string, projectId: string, userId: string) => pickMemories(text, projectId, userId),

  /* ---------- Agent long-term memory ---------- */
  /** GET /agent/memories?projectId=&scope=&cursor=&limit=20 */
  async listMemories(q: { projectId: string; scope?: MemoryScope; cursor?: string | null; limit?: number }, userId: string): Promise<MemoryPage> {
    const vis = visibleMemories(q.projectId, userId);
    const list = q.scope ? vis.filter((m) => m.scope === q.scope) : vis;
    const start = q.cursor ? Number(q.cursor) : 0;
    const limit = q.limit ?? 20;
    const page = list.slice(start, start + limit);
    return delay({ items: page.map((m) => toMemory(m, userId)), nextCursor: start + limit < list.length ? String(start + limit) : null, counts: memCounts(vis) });
  },
  /** GET /agent/memories/search?q=&projectId=&scope=&limit=20 */
  async searchMemories(q: { q: string; projectId: string; scope?: MemoryScope; limit?: number }, userId: string): Promise<MemoryPage> {
    const vis = visibleMemories(q.projectId, userId);
    const words = q.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const grams = words.flatMap((w) => (w.length <= 2 ? [w] : Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2))));
    const hit = (m: StoredMemory) => grams.some((g) => `${m.text} ${m.source.conversationTitle ?? ''}`.toLowerCase().includes(g));
    const list = vis.filter((m) => (!q.scope || m.scope === q.scope) && hit(m)).slice(0, q.limit ?? 20);
    return delay({ items: list.map((m) => toMemory(m, userId)), nextCursor: null, counts: memCounts(vis.filter(hit)) });
  },
  /** GET /agent/memories?ids=… (memories a reply used) */
  async getMemoriesByIds(ids: string[], userId: string): Promise<AgentMemory[]> {
    return delay(memoryStore.filter((m) => ids.includes(m.id)).map((m) => toMemory(m, userId)));
  },
  /** DELETE /agent/memories/{id} → 204 */
  async deleteMemory(id: string, userId: string): Promise<void> {
    const m = memoryStore.find((x) => x.id === id);
    await delay(null);
    if (!m) return; // already gone: idempotent
    if (!memCanDelete(m, userId)) throw Object.assign(new Error('프로젝트 기억은 매니저 이상만 지울 수 있어요'), { code: 'FORBIDDEN' });
    memoryStore = memoryStore.filter((x) => x.id !== id);
  },
  /** GET /settings/agent */
  getAgentSettings: () => delay(agentSettings),
  /** PUT /settings/agent (workspace admin) */
  async saveAgentSettings(input: { memoryEnabled: boolean; baseUpdatedAt: string | null }, by: { id: string; name: string }, isAdmin: boolean): Promise<AgentSettings> {
    await delay(null);
    if (!isAdmin) throw Object.assign(new Error('워크스페이스 관리자만 바꿀 수 있어요'), { code: 'FORBIDDEN' });
    if (input.baseUpdatedAt !== agentSettings.updatedAt) throw Object.assign(new Error('다른 관리자가 먼저 저장했어요. 새로고침 후 다시 시도하세요'), { code: 'CONFLICT' });
    Object.assign(agentSettings, { memoryEnabled: input.memoryEnabled, updatedAt: new Date().toISOString(), updatedBy: by });
    return clone(agentSettings);
  },
};

/** conversation methods and `_` helpers belong to the mock Agent client (agent.ts) */
export type Api = Omit<typeof mockApi, '_recordTurn' | '_pickMemories' | 'listConversations' | 'createConversation' | 'getConversation' | 'listConversationMessages'>;
export const api: Api = USE_MOCK ? mockApi : httpApi;
export { USE_MOCK };
export const permissionDefs = db.permissionDefs;
export const TODAY = db.TODAY;
