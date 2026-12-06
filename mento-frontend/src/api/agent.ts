/**
 * Pluggable Agent client. The chat panel depends only on the AgentClient interface:
 *   GET/POST /projects/{id}/agent/conversations
 *   GET      /projects/{id}/agent/conversations/{cid}/messages?cursor=&limit=30
 *   POST     /projects/{id}/agent/conversations/{cid}/messages  (SSE: user_message / tool / delta / done / error)
 *   POST     /projects/{id}/agent/actions/{actionId}  { confirm }
 * httpAgentClient talks to mento-backend; mockAgentClient (VITE_USE_MOCK) answers in the browser.
 */
import { mockApi } from './client';
import { ApiError, request, readSse, USE_MOCK } from './http';
import type { AgentAction, AgentActionResult, AgentConversation, AgentMessage, AgentToolEvent, Task, User } from './types';
import { delayDays, nowTime } from '../lib/format';

export interface AgentContext {
  projectId: string;
  projectName: string;
  /** active chat model from 설정 > LLM (the real client sends nothing: the service reads it) */
  model: { baseUrl: string; model: string; temperature: number; maxTokens: number };
  tasks: Task[];
  users: User[];
}
export interface AgentScope {
  projectId: string;
  /** stands in for the auth token in the mock */
  userId: string;
  conversationId: string;
}
export interface AgentStreamHandlers {
  /** SSE `tool` event */
  onTool?: (e: AgentToolEvent) => void;
  /** SSE `delta` event: the next piece of the reply text */
  onDelta?: (text: string) => void;
}

export interface AgentClient {
  listConversations(projectId: string, userId: string): Promise<AgentConversation[]>;
  createConversation(projectId: string, userId: string): Promise<AgentConversation>;
  getConversation(conversationId: string, userId: string): Promise<AgentConversation>;
  listMessages(conversationId: string, userId: string, cursor?: string | null): Promise<{ items: AgentMessage[]; nextCursor: string | null }>;
  /** resolves with the SSE `done` payload: the final reply (with usedMemoryIds) and the conversation title */
  send(scope: AgentScope, message: string, ctx: AgentContext, handlers?: AgentStreamHandlers): Promise<{ reply: AgentMessage; title: string }>;
  /** run a suggested action: run = confirm:false (may preview), confirm = apply, cancel = stored as cancelled */
  act(projectId: string, actionId: string, mode: 'run' | 'confirm' | 'cancel', ctx: AgentContext): Promise<AgentActionResult>;
}

/** status line for known tool names (the service may send its own label) */
export const TOOL_LABEL: Record<string, string> = {
  search_tasks: 'Task 검색 중…',
  get_context: '프로젝트 상황 확인 중…',
  get_project_summary: '프로젝트 요약 확인 중…',
  get_member_status: '팀원 현황 확인 중…',
  propose_reschedule: '일정 조정안 만드는 중…',
  search_memories: '기억 확인 중…',
  get_members: '팀원 현황 확인 중…',
  get_schedule: '일정 확인 중…',
  recall_memory: '기억 확인 중…',
  notify: '알림 보내는 중…',
};

let n = 0;
const id = () => `m${Date.now()}-${++n}`;
/** the mock keeps the type inside the id: act:{type}:{n} */
const mockAction = (type: string, label: string): AgentAction => ({ id: `act:${type}:${Date.now()}-${++n}`, type, label, status: 'pending' });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function answer(message: string, ctx: AgentContext): { reply: Omit<AgentMessage, 'id' | 'time' | 'role'>; tools: string[] } {
  const delayed = ctx.tasks.filter((t) => delayDays(t) > 0 && t.status !== 'done');
  const text = message.replace(/\s/g, '');
  if (/지연|늦|delay/i.test(text)) {
    return {
      tools: ['search_tasks'],
      reply: {
        content: delayed.length ? `지연된 task가 ${delayed.length}건 있어요.` : '지연된 task가 없어요. 일정대로 진행 중이에요.',
        tasks: delayed.map((t) => ({ title: t.title, assigneeId: t.assigneeId, badge: `D+${delayDays(t)}` })),
        actions: delayed.length ? [mockAction('notify_assignees', '담당자에게 알림'), mockAction('propose_reschedule', '일정 조정 제안')] : undefined,
      },
    };
  }
  if (/알림/.test(text)) {
    const names = [...new Set(delayed.map((t) => ctx.users.find((u) => u.id === t.assigneeId)?.name))].filter(Boolean);
    return { tools: ['search_tasks', 'notify'], reply: { content: names.length ? `${names.join(', ')} 님에게 지연 알림을 보냈어요.` : '알림을 보낼 대상이 없어요.' } };
  }
  if (/조정|제안/.test(text)) {
    return {
      tools: ['get_schedule'],
      reply: {
        content: delayed.length
          ? `${delayed.map((t) => `'${t.title}'`).join(', ')}의 후속 작업을 ${delayed.length}일씩 미루면 마일스톤(12.14)은 지킬 수 있어요. 적용할까요?`
          : '조정이 필요한 일정이 없어요.',
      },
    };
  }
  if (/팀|휴가|누가/.test(text)) {
    return { tools: ['get_members'], reply: { content: '이번 주에는 이지은 님이 12.08까지 휴가예요. 박민수 님은 진행 중 Task가 많아 과부하예요.' } };
  }
  if (/진행|현황|요약/.test(text)) {
    const total = ctx.tasks.length;
    const done = ctx.tasks.filter((t) => t.status === 'done').length;
    return { tools: ['search_tasks'], reply: { content: `${ctx.projectName}: Task ${total}개 중 ${done}개 완료, 지연 ${delayed.length}건이에요.` } };
  }
  return { tools: [], reply: { content: `${ctx.projectName} 기준으로 일정, 지연, 진행 현황을 물어보세요.` } };
}

export const mockAgentClient: AgentClient = {
  listConversations: (projectId, userId) => mockApi.listConversations(projectId, userId),
  createConversation: (projectId, userId) => mockApi.createConversation(projectId, userId),
  getConversation: (cid, userId) => mockApi.getConversation(cid, userId),
  listMessages: (cid, userId, cursor) => mockApi.listConversationMessages(cid, userId, cursor),

  async act(_projectId, actionId, mode, ctx) {
    await wait(mode === 'cancel' ? 150 : 500);
    if (mode === 'cancel') return { status: 'cancelled', reply: null };
    const confirm = mode === 'confirm';
    const type = actionId.split(':')[1];
    const delayed = ctx.tasks.filter((t) => delayDays(t) > 0 && t.status !== 'done');
    const reply = (content: string): AgentMessage => ({ id: id(), role: 'agent', time: nowTime(), content });
    if (type === 'notify_assignees') {
      if (!confirm) return { status: 'needs_confirmation', reply: reply(`지연된 Task ${delayed.length}개의 담당자에게 알림을 보낼까요?`) };
      const names = [...new Set(delayed.map((t) => ctx.users.find((u) => u.id === t.assigneeId)?.name))].filter(Boolean);
      return { status: 'done', reply: reply(names.length ? `${names.join(', ')} 님에게 알림을 보냈어요.` : '알림을 보낼 대상이 없어요.') };
    }
    if (type === 'propose_reschedule') {
      if (!confirm) return { status: 'needs_confirmation', reply: reply(`Task ${delayed.length}개의 일정이 바뀌어요. 마일스톤(릴리즈 12.14)은 지킬 수 있어요. 적용할까요?`) };
      return { status: 'done', reply: reply(`일정 ${delayed.length}건을 조정했어요.`) };
    }
    return { status: 'failed', reply: reply('알 수 없는 제안이에요.') };
  },

  async send(scope, message, ctx, handlers) {
    const mine: AgentMessage = { id: id(), role: 'user', content: message, time: nowTime() };
    const { reply, tools } = answer(message, ctx);
    const used = mockApi._pickMemories(message, scope.projectId, scope.userId);
    // replay the SSE `tool` events the service would stream
    if (used.length) tools.unshift('recall_memory');
    for (const name of tools) {
      handlers?.onTool?.({ name, status: 'start', label: TOOL_LABEL[name] });
      await wait(450);
      handlers?.onTool?.({ name, status: 'end' });
    }
    await wait(tools.length ? 250 : 600);
    for (const piece of reply.content.match(/.{1,6}/gs) ?? []) {
      handlers?.onDelta?.(piece);
      await wait(30);
    }
    const full: AgentMessage = { id: id(), role: 'agent', time: nowTime(), ...reply, ...(used.length ? { usedMemoryIds: used } : {}) };
    const { title } = await mockApi._recordTurn(scope.conversationId, scope.userId, [mine, full]);
    return { reply: full, title };
  },
};

/* ---------- HTTP + SSE (mento-backend) ---------- */
interface ConversationDto {
  id: string;
  projectId: string;
  title: string;
  lastMessageAt: string;
}
interface MessageDto {
  id: string;
  role: 'agent' | 'user';
  content: string;
  createdAt: string;
  tasks?: { taskId: string | null; title: string; assigneeId: string | null; badge: string }[];
  actions?: (Omit<AgentAction, 'status'> & { status?: string | null })[];
  usedMemoryIds?: string[];
}
const clock = (iso: string) => {
  const d = new Date(iso);
  return `${d.getHours() < 12 ? '오전' : '오후'} ${((d.getHours() + 11) % 12) + 1}:${String(d.getMinutes()).padStart(2, '0')}`;
};
export const toAgentMessage = (m: MessageDto): AgentMessage => ({
  id: m.id,
  role: m.role,
  content: m.content,
  time: clock(m.createdAt),
  ...(m.tasks?.length ? { tasks: m.tasks } : {}),
  ...(m.actions?.length ? { actions: m.actions.map((a) => ({ ...a, status: a.status ?? 'pending' })) } : {}),
  ...(m.usedMemoryIds?.length ? { usedMemoryIds: m.usedMemoryIds } : {}),
});
const toConversation = (c: ConversationDto): AgentConversation => ({ id: c.id, projectId: c.projectId, title: c.title, lastMessageAt: c.lastMessageAt });

/** message endpoints are project-scoped: remember each conversation's project */
const convProject = new Map<string, string>();
const remember = (c: ConversationDto) => {
  convProject.set(c.id, c.projectId);
  return toConversation(c);
};
const projectOf = (cid: string) => {
  const pid = convProject.get(cid);
  if (!pid) throw new ApiError(404, 'NOT_FOUND', '대화를 찾을 수 없어요');
  return pid;
};

export const httpAgentClient: AgentClient = {
  async listConversations(projectId) {
    const r = await request<{ items: ConversationDto[] }>(`/projects/${projectId}/agent/conversations`);
    return r.items.map(remember);
  },
  async createConversation(projectId) {
    return remember(await request<ConversationDto>(`/projects/${projectId}/agent/conversations`, { method: 'POST', body: {} }));
  },
  async getConversation(cid) {
    return remember(await request<ConversationDto>(`/agent/conversations/${cid}`));
  },
  async listMessages(cid, _userId, cursor) {
    const r = await request<{ items: MessageDto[]; nextCursor: string | null }>(`/projects/${projectOf(cid)}/agent/conversations/${cid}/messages`, { query: { cursor, limit: 30 } });
    return { items: r.items.map(toAgentMessage), nextCursor: r.nextCursor };
  },
  async send(scope, message, _ctx, handlers) {
    const res = await request<Response>(`/projects/${scope.projectId}/agent/conversations/${scope.conversationId}/messages`, {
      method: 'POST',
      body: { content: message },
      headers: { Accept: 'text/event-stream' },
      raw: true,
      quiet: true,
    });
    let done: { message: MessageDto; conversation: ConversationDto } | null = null;
    let failure: ApiError | null = null;
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      await readSse(res, (event, data) => {
        if (event === 'tool') {
          // mento-agent sends running | done | error
          const t = data as { name: string; status: string; label?: string };
          handlers?.onTool?.({ name: t.name, status: t.status === 'running' ? 'start' : t.status === 'error' ? 'error' : 'end', label: t.label });
        } else if (event === 'delta') handlers?.onDelta?.((data as { text?: string }).text ?? '');
        else if (event === 'done') done = data as typeof done;
        else if (event === 'error') {
          const e = data as { code?: string; message?: string };
          failure = new ApiError(502, e.code ?? 'AGENT_ERROR', e.message ?? 'Agent 응답을 받지 못했어요');
        }
      });
    } else {
      const j = (await res.json()) as { reply: MessageDto; conversation: ConversationDto };
      done = { message: j.reply, conversation: j.conversation };
    }
    if (failure) throw failure;
    const d = done as { message: MessageDto; conversation: ConversationDto } | null;
    if (!d) throw new ApiError(502, 'AGENT_ERROR', 'Agent 응답이 끊겼어요');
    return { reply: toAgentMessage(d.message), title: d.conversation.title };
  },
  async act(projectId, actionId, mode) {
    const body = mode === 'cancel' ? { cancel: true } : { confirm: mode === 'confirm' };
    const r = await request<{ status: string; reply: MessageDto | null }>(`/projects/${projectId}/agent/actions/${actionId}`, { method: 'POST', body, quiet: true });
    return { status: r.status, reply: r.reply ? toAgentMessage(r.reply) : null };
  },
};

export const agentClient: AgentClient = USE_MOCK ? mockAgentClient : httpAgentClient;
