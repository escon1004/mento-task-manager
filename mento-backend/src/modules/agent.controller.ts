import { Body, Controller, Get, HttpCode, Logger, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtService } from '@nestjs/jwt';
import type { AgentAction, AgentConversation, AgentMessage, AgentMessageTask } from '@prisma/client';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { CurrentUser, type AccessTokenPayload, type AuthUser } from '../common/auth';
import { addDays, today, ts } from '../common/dates';
import { AppError, Errors } from '../common/errors';
import { RateLimiter } from '../common/rate-limit';
import { Doc, zLimit, zp } from '../common/zod';
import type { TaskDto } from '../domain/serializers';
import { S } from '../domain/schemas';
import { AccessService, type ProjectCtx } from '../services/access.service';
import { ActivityService, actorLabel } from '../services/activity.service';
import { DashboardService } from '../services/dashboard.service';
import { EventsService } from '../services/events.service';
import { LlmService } from '../services/llm.service';
import { MemoryService } from '../services/memory.service';
import { OutboxService } from '../search/outbox.service';
import { NotificationsService } from '../services/notifications.service';
import { PrismaService } from '../services/prisma.service';
import { TaskQueryService } from '../services/task-query.service';

const SendBody = z.object({ content: z.string().trim().min(1).max(2000) });
const ActionBody = z.object({
  confirm: z.boolean().default(false),
  cancel: z.boolean().default(false).describe('true = dismiss the suggestion: status cancelled, no longer executable'),
});
const PageQuery = z.object({ cursor: z.string().optional(), limit: zLimit(30, 100) });
const CreateConversation = z.object({ title: z.string().trim().min(1).max(100).optional() });

/**
 * What mento-agent returns: the DoneBody `{ message:{content,tasks,actions,model}, newSummary, memoryCandidates, usedMemoryIds, usage }`
 * (JSON body or the final SSE `done` event). A flat `{content,…}` (built-in mock) is accepted too.
 * Agent actions are self-contained objects (apply_proposal / propose_reschedule / notify_assignees); they are stored
 * whole and sent back unchanged to POST {AGENT_URL}/v1/actions. Built-in mock actions carry a `payload` instead.
 */
const AgentActionIn = z
  .object({ id: z.string().optional(), type: z.string(), label: z.string(), payload: z.record(z.string(), z.unknown()).optional() })
  .passthrough();
const AgentReply = z.preprocess(
  (v) => (v && typeof v === 'object' && 'message' in v && (v as { message: unknown }).message && typeof (v as { message: unknown }).message === 'object'
    ? { ...(v as Record<string, unknown>), ...((v as { message: Record<string, unknown> }).message) }
    : v),
  z.object({
    content: z.string(),
    model: z.string().nullable().optional(),
    tasks: z
      .array(z.object({ taskId: z.string().nullable().optional(), title: z.string(), assigneeId: z.string().nullable().optional(), badge: z.string().nullable().default('') }))
      .default([]),
    actions: z.array(AgentActionIn).default([]),
    newSummary: z.string().nullable().optional(),
    usedMemoryIds: z.array(z.string()).default([]),
    memoryCandidates: z.array(z.object({ scope: z.enum(['user', 'project']), kind: z.enum(['preference', 'decision', 'fact']), text: z.string() })).default([]),
    toolLogs: z.array(z.object({ tool: z.string(), args: z.unknown().optional(), ok: z.boolean().default(true), ms: z.number().default(0) })).default([]),
    usage: z.object({ inputTokens: z.number().int().optional(), outputTokens: z.number().int().optional() }).partial().nullable().optional(),
  }),
);
/** POST {AGENT_URL}/v1/actions response */
const AgentActionResponse = z.object({
  status: z.enum(['done', 'needs_confirmation', 'failed']),
  message: z.object({ content: z.string(), tasks: z.array(z.any()).default([]), actions: z.array(AgentActionIn).default([]), model: z.string().nullable().optional() }).nullable().optional(),
  changes: z.array(z.any()).default([]),
});
type AgentReplyT = {
  content: string;
  model?: string | null;
  tasks?: { taskId?: string | null; title: string; assigneeId?: string | null; badge?: string | null }[];
  actions?: z.input<typeof AgentActionIn>[];
  usage?: { inputTokens?: number; outputTokens?: number } | null;
  toolLogs?: { tool: string; args?: unknown; ok?: boolean; ms?: number }[];
};
type AgentReplyParsed = z.output<typeof AgentReply>;

interface Change {
  taskId: string;
  field: 'startDate' | 'endDate' | 'expectedEndDate';
  from: string | null;
  to: string | null;
}

const MOCK_MODEL = 'mento-mock';
const HISTORY_SIZE = 20;
const SUMMARY_AFTER = 30;

type MsgRow = AgentMessage & { tasks: AgentMessageTask[]; actions: AgentAction[] };
const toAgentMessage = (m: MsgRow) => ({
  id: m.id,
  conversationId: m.conversationId,
  role: m.role as 'agent' | 'user',
  content: m.content,
  createdAt: ts(m.createdAt)!,
  tasks: [...m.tasks].sort((a, b) => a.position - b.position).map((t) => ({ taskId: t.taskId, title: t.title, assigneeId: t.assigneeId, badge: t.badge })),
  actions: m.actions.map((a) => {
    const p = parseJson<{ remote?: boolean; action?: Record<string, unknown> }>(a.payload);
    // remote (agent) actions expose their self-contained fields (proposalId, kind, summary, changes, warnings, params)
    return p.remote && p.action ? { ...p.action, id: a.id, type: a.type, label: a.label, status: a.status } : { id: a.id, type: a.type, label: a.label, status: a.status };
  }),
  model: m.model ?? null,
});
const msgInclude = { tasks: true, actions: true } as const;
function parseJson<T>(s: string | null | undefined): Partial<T> {
  try {
    return s ? (JSON.parse(s) as T) : {};
  } catch {
    return {};
  }
}
const toConversation = (c: AgentConversation) => ({ id: c.id, projectId: c.projectId, title: c.title, lastMessageAt: ts(c.lastMessageAt)!, createdAt: ts(c.createdAt)! });

/**
 * Agent relay (spec §13 + conversations/memory). The agent is stateless: this server stores conversations,
 * summaries and long-term memory, assembles the context, and forwards to mento-agent (AGENT_URL) with a
 * 5-minute delegated user token so MCP calls the API *as that user*.
 * AGENT_MODE=mock or an unreachable agent → built-in scenario answers from the real DB (delayed tasks etc).
 */
@ApiTags('agent')
@ApiBearerAuth()
@Controller('projects/:projectId/agent')
export class AgentController {
  private readonly log = new Logger('Agent');
  private readonly limiter = new RateLimiter(20, 60_000);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly tasks: TaskQueryService,
    private readonly dashboard: DashboardService,
    private readonly activity: ActivityService,
    private readonly events: EventsService,
    private readonly notifications: NotificationsService,
    private readonly llm: LlmService,
    private readonly jwt: JwtService,
    private readonly memory: MemoryService,
    private readonly outbox: OutboxService,
  ) {}

  // ------------------------------------------------------------------ conversations
  /** Conversations are private to their user: someone else's id → 404. */
  private async conversation(ctx: ProjectCtx, id: string) {
    const c = await this.prisma.agentConversation.findFirst({ where: { id, projectId: ctx.project.id, userId: ctx.user.id } });
    if (!c) throw Errors.notFound('대화');
    return c;
  }

  private async latestConversation(ctx: ProjectCtx) {
    return (
      (await this.prisma.agentConversation.findFirst({ where: { projectId: ctx.project.id, userId: ctx.user.id }, orderBy: { lastMessageAt: 'desc' } })) ??
      (await this.prisma.agentConversation.create({ data: { projectId: ctx.project.id, userId: ctx.user.id } }))
    );
  }

  @Get('conversations')
  @Doc({ summary: '내 대화 목록 — 최근 메시지순', permission: 'view.boards', response: S.AgentConversationList })
  async conversations(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) {
    await this.access.require(u, projectId, 'view.boards');
    const rows = await this.prisma.agentConversation.findMany({ where: { projectId, userId: u.id }, orderBy: { lastMessageAt: 'desc' }, take: 100 });
    return { items: rows.map(toConversation) };
  }

  @Post('conversations')
  @Doc({ summary: '새 대화 만들기', permission: 'view.boards', body: CreateConversation, response: S.AgentConversation, status: 201 })
  async createConversation(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Body(zp(CreateConversation)) body: z.infer<typeof CreateConversation>) {
    await this.access.require(u, projectId, 'view.boards');
    return toConversation(await this.prisma.agentConversation.create({ data: { projectId, userId: u.id, ...(body.title ? { title: body.title } : {}) } }));
  }

  @Get('conversations/:conversationId/messages')
  @Doc({ summary: '대화 메시지 — 오래된 것 → 최신 순, nextCursor로 더 오래된 페이지', permission: 'view.boards', query: PageQuery, response: S.AgentMessagePage })
  async conversationMessages(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Param('conversationId') cid: string, @Query(zp(PageQuery)) q: z.infer<typeof PageQuery>) {
    const ctx = await this.access.require(u, projectId, 'view.boards');
    const conv = await this.conversation(ctx, cid);
    return this.messagePage(conv.id, q);
  }

  @Post('conversations/:conversationId/messages')
  @Doc({
    summary: '대화에 메시지 보내기 — Accept: text/event-stream 이면 SSE(user_message·delta·tool·done·error), 아니면 JSON { userMessage, reply }',
    description: 'AGENT_MODE=llm 이고 채팅 모델 설정이 없으면 409 LLM_NOT_CONFIGURED. Agent 서버가 꺼져 있으면 내장 mock으로 답합니다.',
    permission: 'view.boards',
    body: SendBody,
    response: S.AgentSendJson,
  })
  async sendToConversation(
    @CurrentUser() u: AuthUser,
    @Param('projectId') projectId: string,
    @Param('conversationId') cid: string,
    @Body(zp(SendBody)) body: z.infer<typeof SendBody>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const ctx = await this.access.require(u, projectId, 'view.boards');
    const conv = await this.conversation(ctx, cid);
    return this.send(ctx, conv, body.content, req, res);
  }

  // legacy single-thread endpoints (spec §13.1/13.2): the most recent conversation, created on demand
  @Get('messages')
  @Doc({ summary: '대화 내역 (13.1) — 가장 최근 대화. 오래된 것 → 최신 순', permission: 'view.boards', query: PageQuery, response: S.AgentMessagePage })
  async history(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Query(zp(PageQuery)) q: z.infer<typeof PageQuery>) {
    const ctx = await this.access.require(u, projectId, 'view.boards');
    const conv = await this.latestConversation(ctx);
    return this.messagePage(conv.id, q);
  }

  @Post('messages')
  @Doc({
    summary: '메시지 보내기 (13.2) — 가장 최근 대화에 이어서. SSE 또는 JSON',
    permission: 'view.boards',
    body: SendBody,
    response: S.AgentSendJson,
  })
  async sendLegacy(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Body(zp(SendBody)) body: z.infer<typeof SendBody>, @Req() req: Request, @Res() res: Response) {
    const ctx = await this.access.require(u, projectId, 'view.boards');
    return this.send(ctx, await this.latestConversation(ctx), body.content, req, res);
  }

  private async messagePage(conversationId: string, q: z.infer<typeof PageQuery>) {
    const cursor = q.cursor ? await this.prisma.agentMessage.findFirst({ where: { id: q.cursor, conversationId } }) : null;
    const rows = await this.prisma.agentMessage.findMany({
      where: { conversationId, ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}) },
      include: msgInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
    });
    const page = rows.slice(0, q.limit);
    return { items: page.reverse().map(toAgentMessage), nextCursor: rows.length > q.limit ? (page[0]?.id ?? null) : null };
  }

  // ------------------------------------------------------------------ send (proxy flow)
  private async send(ctx: ProjectCtx, conv: AgentConversation, content: string, req: Request, res: Response) {
    const u = ctx.user;
    const wait = this.limiter.blockedFor(u.id);
    if (wait > 0) throw Errors.rateLimited(wait);
    this.limiter.hit(u.id);

    const llmCfg = this.llm.resolve(await this.llm.get(u.workspaceId));
    if (config.agentMode === 'llm' && !llmCfg.configured) throw new AppError(409, 'LLM_NOT_CONFIGURED', '설정 > LLM 에서 모델을 연결하세요');

    // 1. save the user message
    const isFirst = (await this.prisma.agentMessage.count({ where: { conversationId: conv.id } })) === 0;
    const userMsg = await this.prisma.agentMessage.create({ data: { conversationId: conv.id, projectId: ctx.project.id, userId: u.id, role: 'user', content }, include: msgInclude });
    await this.prisma.agentConversation.update({
      where: { id: conv.id },
      data: { lastMessageAt: new Date(), ...(isFirst && conv.title === '새 대화' ? { title: content.length > 30 ? content.slice(0, 30) + '…' : content } : {}) },
    });
    const userDto = toAgentMessage(userMsg);
    const sse = (req.header('accept') ?? '').includes('text/event-stream');
    const write = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    if (sse) {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      write('user_message', userDto);
    }

    let reply: AgentReplyParsed;
    try {
      if (config.agentMode === 'mock') {
        reply = await this.mockTurn(ctx, content, sse ? write : null);
      } else {
        const context = await this.buildContext(ctx, conv, userMsg.id, content);
        reply = await this.forward(ctx, conv, content, context, sse ? write : null, req).catch(async (e) => {
          if (e instanceof AppError) throw e;
          this.log.warn(`agent unreachable (${(e as Error).message}); answering with built-in mock`);
          return this.mockTurn(ctx, content, sse ? write : null);
        });
      }
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError(502, 'LLM_UNAVAILABLE', '모델 서버에 연결할 수 없어요');
      if (sse) {
        write('error', { code: err.code, message: err.message });
        return res.end();
      }
      throw err;
    }

    // 4. done: save the reply, summary, memory, tool logs, usage
    const saved = await this.saveReply(ctx, conv.id, reply);
    await this.afterReply(ctx, conv, userMsg.id, saved.id, reply);
    const message = { ...saved, usedMemoryIds: reply.usedMemoryIds };
    const c = await this.prisma.agentConversation.findUniqueOrThrow({ where: { id: conv.id } });
    const conversation = { id: c.id, title: c.title, lastMessageAt: ts(c.lastMessageAt)! };
    if (sse) {
      if (reply.model === MOCK_MODEL) for (const chunk of chunks(reply.content)) write('delta', { text: chunk });
      // spec shape { message, conversation }; the message fields are also spread at the top level for older clients
      write('done', { ...message, message, conversation });
      return res.end();
    }
    res.status(200).json({ userMessage: userDto, reply: message, conversation });
  }

  /** Built-in mock turn, shaped like a real agent turn: tool events, memories from context, usedMemoryIds. */
  private async mockTurn(ctx: ProjectCtx, content: string, write: ((event: string, data: unknown) => void) | null): Promise<AgentReplyParsed> {
    const tool = /지연|늦|밀린|delay|알림|조정|미루/i.test(content) ? 'list_tasks' : /진행|현황|요약|상황|summary/i.test(content) ? 'get_project_summary' : 'search_tasks';
    write?.('tool', { name: tool, status: 'running' });
    const memories = await this.memory.contextMemories(ctx.user, ctx.project.id, content);
    const r = AgentReply.parse(await this.mockReply(ctx, content));
    write?.('tool', { name: tool, status: 'done' });
    // only offer chips the user may actually run: notify needs task.editAll, reschedule also project.gantt
    const can = (t: string) => ctx.perms.has('task.editAll') && (t !== 'propose_reschedule' || ctx.perms.has('project.gantt'));
    const actions = r.actions.filter((a) => can(a.type));
    const content2 = actions.length || !r.actions.length ? r.content : r.content.replace(/\s*(지연된 Task 담당자에게 알림을 보낼까요\?|바뀔 내용을 확인해 보세요\.)$/, '');
    return { ...r, content: content2, actions, usedMemoryIds: memories.map((m) => m.id) };
  }

  /** 2. context for the stateless agent */
  private async buildContext(ctx: ProjectCtx, conv: AgentConversation, currentMessageId: string, content: string) {
    const recent = await this.prisma.agentMessage.findMany({
      where: { conversationId: conv.id, id: { not: currentMessageId } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: HISTORY_SIZE,
      include: msgInclude,
    });
    const until = conv.summarizedUntilMessageId ? await this.prisma.agentMessage.findUnique({ where: { id: conv.summarizedUntilMessageId } }) : null;
    const sinceSummary = await this.prisma.agentMessage.count({ where: { conversationId: conv.id, ...(until ? { createdAt: { gt: until.createdAt } } : {}) } });
    return {
      history: recent.reverse().map((m) => {
        const dto = toAgentMessage(m);
        return { role: dto.role, content: dto.content, createdAt: dto.createdAt, ...(dto.tasks.length ? { tasks: dto.tasks } : {}), ...(dto.actions.length ? { actions: dto.actions } : {}) };
      }),
      summary: conv.summary ?? null,
      needsSummary: sinceSummary > SUMMARY_AFTER,
      memories: await this.memory.contextMemories(ctx.user, ctx.project.id, content),
      user: { id: ctx.user.id, name: ctx.user.name, role: ctx.role, canProjectMemory: ctx.perms.has('task.editAll') },
      summaryUntilMessageId: currentMessageId,
    };
  }

  private async saveReply(ctx: ProjectCtx, conversationId: string, r: AgentReplyT) {
    const msg = await this.prisma.agentMessage.create({
      data: {
        conversationId,
        projectId: ctx.project.id,
        userId: ctx.user.id,
        role: 'agent',
        content: r.content,
        model: r.model ?? null,
        inputTokens: r.usage?.inputTokens ?? null,
        outputTokens: r.usage?.outputTokens ?? null,
        tasks: { create: (r.tasks ?? []).map((t, i) => ({ position: i, taskId: t.taskId ?? null, title: t.title, assigneeId: t.assigneeId ?? null, badge: t.badge ?? '' })) },
        toolLogs: { create: (r.toolLogs ?? []).map((l) => ({ tool: l.tool, argsJson: JSON.stringify(l.args ?? {}), ok: l.ok ?? true, ms: Math.round(l.ms ?? 0) })) },
      },
    });
    for (const a of r.actions ?? []) {
      await this.prisma.agentAction.create({
        data: {
          messageId: msg.id,
          projectId: ctx.project.id,
          userId: ctx.user.id,
          type: a.type,
          label: a.label,
          // built-in mock actions have a payload; agent actions are stored whole and replayed to /v1/actions
          payload: JSON.stringify(a.payload !== undefined ? a.payload : { remote: true, action: a }),
        },
      });
    }
    await this.prisma.agentConversation.update({ where: { id: conversationId }, data: { lastMessageAt: new Date() } });
    return toAgentMessage(await this.prisma.agentMessage.findUniqueOrThrow({ where: { id: msg.id }, include: msgInclude }));
  }

  private async afterReply(ctx: ProjectCtx, conv: AgentConversation, userMessageId: string, replyId: string, r: AgentReplyParsed) {
    if (r.newSummary) {
      await this.prisma.agentConversation.update({ where: { id: conv.id }, data: { summary: r.newSummary, summarizedUntilMessageId: userMessageId } });
    }
    await this.memory.markUsed(ctx.user, r.usedMemoryIds);
    await this.memory.storeCandidates(ctx.user, ctx.project.id, r.memoryCandidates, { conversationId: conv.id, messageId: replyId }, ctx.perms.has('task.editAll'));
    if (r.usage) this.log.log(`usage conv=${conv.id} model=${r.model ?? '-'} in=${r.usage.inputTokens ?? 0} out=${r.usage.outputTokens ?? 0}`);
  }

  /** Delegated, short-lived token: same user, marked via=agent so activity shows "Agent(이름 요청)". */
  private agentToken(ctx: ProjectCtx) {
    return this.jwt.signAsync({ sub: ctx.user.id, typ: 'access', via: 'agent', pid: ctx.project.id } satisfies AccessTokenPayload, { expiresIn: config.agentTokenTtl });
  }

  /**
   * 3. Contract with mento-agent:  POST {AGENT_URL}/v1/messages
   *   headers: Authorization: Bearer <5-min user token>, X-Request-Id, x-internal-token
   *   body: { conversationId, projectId, projectName, requestId, today, content, user, history, summary, needsSummary, memories, backendUrl }
   *   reply: JSON AgentReply, or SSE `delta {text}` · `tool {name,status,label?}` … `done {AgentReply}` / `error {code,message}`
   *   (delta/tool/error are relayed to the browser as-is)
   */
  private async forward(
    ctx: ProjectCtx,
    conv: AgentConversation,
    content: string,
    context: Awaited<ReturnType<AgentController['buildContext']>>,
    write: ((event: string, data: unknown) => void) | null,
    req: Request,
  ): Promise<AgentReplyParsed> {
    const { summaryUntilMessageId: _s, ...ctxBody } = context;
    const requestId = String(req.id ?? '');
    const res = await fetch(`${config.agentUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: write ? 'text/event-stream' : 'application/json',
        authorization: `Bearer ${await this.agentToken(ctx)}`,
        'x-request-id': requestId,
        'x-internal-token': config.internalToken,
      },
      body: JSON.stringify({
        conversationId: conv.id,
        projectId: ctx.project.id,
        projectName: ctx.project.name,
        requestId,
        today: today(),
        content,
        ...ctxBody,
        backendUrl: config.backendPublicUrl,
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (res.status === 409) throw new AppError(409, 'LLM_NOT_CONFIGURED', '설정 > LLM 에서 모델을 연결하세요');
    if (!res.ok) throw new AppError(502, 'LLM_UNAVAILABLE', '모델 서버에 연결할 수 없어요');

    if (!(res.headers.get('content-type') ?? '').includes('text/event-stream')) return AgentReply.parse(await res.json());

    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let final: AgentReplyParsed | null = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const event = /^event: ?(.*)$/m.exec(block)?.[1]?.trim() ?? 'message';
        const data = block
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n');
        if (!data) continue;
        const parsed = JSON.parse(data);
        if (event === 'done') final = AgentReply.parse(parsed);
        else if (event === 'error') throw new AppError(502, parsed.code ?? 'LLM_UNAVAILABLE', parsed.message ?? '모델 서버 오류');
        else if (write && (event === 'delta' || event === 'tool')) write(event, parsed);
      }
    }
    if (!final) throw new AppError(502, 'LLM_UNAVAILABLE', 'Agent 응답이 끝나지 않았어요');
    return final;
  }

  // ------------------------------------------------------------------ built-in mock (offline demo)
  private async mockReply(ctx: ProjectCtx, message: string): Promise<AgentReplyT> {
    const projectId = ctx.project.id;
    const all = await this.tasks.all(projectId);
    const delayed = all.filter((t) => t.isDelayed).sort((a, b) => b.delayDays - a.delayDays);
    const users = await this.prisma.user.findMany({ where: { memberships: { some: { projectId } } }, select: { id: true, name: true } });
    const nameOf = (id: string) => users.find((x) => x.id === id)?.name ?? '';
    const text = message.replace(/\s/g, '');
    const ids = delayed.map((t) => t.id);
    const card = (t: TaskDto) => ({ taskId: t.id, title: t.title, assigneeId: t.assigneeId, badge: `D+${t.delayDays}` });
    const base = { model: MOCK_MODEL };

    if (/알림|알려줘서|재촉|nudge/i.test(text) && !/지연된|알려줘/.test(text)) {
      return { ...base, content: delayed.length ? '지연된 Task 담당자에게 알림을 보낼까요?' : '알림을 보낼 지연 Task가 없어요.', tasks: delayed.map(card), actions: delayed.length ? [{ type: 'notify_assignees', label: '담당자에게 알림', payload: { taskIds: ids } }] : [] };
    }
    if (/조정|미루|reschedule/i.test(text)) {
      if (!delayed.length) return { ...base, content: '조정이 필요한 일정이 없어요.', tasks: [], actions: [] };
      return { ...base, content: '지연된 Task의 후속 일정을 지연 일수만큼 미루는 안을 만들 수 있어요. 바뀔 내용을 확인해 보세요.', tasks: delayed.map(card), actions: [{ type: 'propose_reschedule', label: '일정 조정안 보기', payload: { taskIds: ids } }] };
    }
    if (/지연|늦|밀린|delay/i.test(text)) {
      return {
        ...base,
        content: delayed.length ? `지연된 task가 ${delayed.length}건 있어요.` : '지연된 task가 없어요. 일정대로 진행 중이에요.',
        tasks: delayed.map(card),
        actions: delayed.length
          ? [
              { type: 'notify_assignees', label: '담당자에게 알림', payload: { taskIds: ids } },
              { type: 'propose_reschedule', label: '일정 조정 제안', payload: { taskIds: ids } },
            ]
          : [],
      };
    }
    if (/진행|현황|요약|상황|summary/i.test(text)) {
      const o = await this.dashboard.overview(projectId);
      return {
        ...base,
        content: `${ctx.project.name}: Task ${o.stats.total}개 중 ${o.stats.done}개 완료(${o.stats.donePercent}%), 진행중 ${o.stats.progress}개, 지연 ${o.stats.delayed}건이에요.${o.overloadedMembers.length ? ` 업무가 몰린 사람: ${o.overloadedMembers.map((m) => `${m.name}(${m.activeTaskCount})`).join(', ')}.` : ''}`,
        tasks: o.delayedTasks.map(card),
        actions: [],
      };
    }
    const mine = all.filter((t) => t.status !== 'done' && (t.assigneeId === ctx.user.id || t.participantIds.includes(ctx.user.id)));
    if (/내|나의|my/i.test(text) && /작업|할일|task/i.test(text)) {
      return { ...base, content: `${ctx.user.name} 님이 맡거나 참여한 진행 중 Task가 ${mine.length}개 있어요.`, tasks: mine.slice(0, 5).map((t) => ({ ...card(t), badge: t.isDelayed ? `D+${t.delayDays}` : `~${t.endDate.slice(5).replace('-', '.')}` })), actions: [] };
    }
    void nameOf;
    return { ...base, content: `${ctx.project.name} 기준으로 일정, 지연, 진행 현황을 물어보세요. (예: "이번 주 지연된 task 알려줘")`, tasks: [], actions: [] };
  }

  // ------------------------------------------------------------------ actions (13.3)
  @Post('actions/:actionId')
  @HttpCode(200)
  @Doc({
    summary: '제안 실행 (13.3) — confirm:false 미리보기 → confirm:true 적용, cancel:true 취소. 적용·취소된 제안은 409',
    permission: '실제로 바뀌는 대상 기준 (알림: task.editAll, 일정 변경: project.gantt)',
    body: ActionBody,
    response: S.AgentActionResult,
  })
  async action(
    @CurrentUser() u: AuthUser,
    @Param('projectId') projectId: string,
    @Param('actionId') actionId: string,
    @Body(zp(ActionBody)) body: z.infer<typeof ActionBody>,
    @Req() req: Request,
  ) {
    const ctx = await this.access.require(u, projectId, 'view.boards');
    const action = await this.prisma.agentAction.findFirst({ where: { id: actionId, projectId, userId: u.id } });
    if (!action) throw Errors.notFound('제안');
    if (action.status === 'done') throw Errors.conflict('이미 실행한 제안이에요');
    if (action.status === 'cancelled') throw Errors.conflict('취소한 제안이에요');
    if (body.cancel) {
      await this.prisma.agentAction.update({ where: { id: action.id }, data: { status: 'cancelled' } });
      return { status: 'cancelled' as const, message: null, reply: null, changes: [] };
    }
    const payload = parseJson<{ taskIds?: string[]; changes?: Change[]; remote?: boolean; action?: Record<string, unknown> }>(action.payload);
    if (payload.remote && payload.action) return this.remoteAction(ctx, action, payload.action, body.confirm, req);
    // the action runs as the requesting user but is recorded as an Agent change
    const agentUser: AuthUser = { ...u, via: 'agent' };

    const origin = await this.prisma.agentMessage.findUniqueOrThrow({ where: { id: action.messageId }, select: { conversationId: true } });
    const finish = async (status: 'done' | 'needs_confirmation' | 'failed', content: string, changes: Change[] = [], extra: Partial<AgentReplyT> = {}) => {
      await this.prisma.agentAction.update({ where: { id: action.id }, data: { status, payload: JSON.stringify({ ...payload, changes }) } });
      const reply = await this.saveReply(ctx, origin.conversationId, { content, model: MOCK_MODEL, tasks: extra.tasks ?? [], actions: extra.actions ?? [] });
      return { status, reply, changes };
    };

    if (action.type === 'notify_assignees') {
      this.access.check(ctx, 'task.editAll');
      const list = (await this.tasks.all(projectId)).filter((t) => (payload.taskIds ?? []).includes(t.id));
      if (!body.confirm) {
        // preview only: nothing is sent until confirm:true
        const people = await this.prisma.user.findMany({ where: { id: { in: [...new Set(list.map((t) => t.assigneeId))] } }, select: { id: true, name: true } });
        if (!list.length) return finish('failed', '알림을 보낼 대상이 없어요.');
        return finish('needs_confirmation', `${people.map((p) => p.name).join(', ')} 님에게 지연 알림을 보낼까요?`, [], {
          tasks: list.map((t) => ({ taskId: t.id, title: t.title, assigneeId: t.assigneeId, badge: t.isDelayed ? `D+${t.delayDays}` : '' })),
        });
      }
      for (const t of list) {
        await this.notifications.create({
          userId: t.assigneeId,
          type: 'agent_nudge',
          projectId,
          taskId: t.id,
          actorId: u.id,
          text: `${actorLabel(agentUser)}: '${t.title}'${t.isDelayed ? `이(가) ${t.delayDays}일 지연됐어요` : ' 진행 상황을 확인해 주세요'}`,
        });
      }
      const names = await this.prisma.user.findMany({ where: { id: { in: [...new Set(list.map((t) => t.assigneeId))] } }, select: { name: true } });
      return finish('done', names.length ? `${names.map((n) => n.name).join(', ')} 님에게 알림을 보냈어요.` : '알림을 보낼 대상이 없어요.');
    }

    if (action.type === 'propose_reschedule') {
      const changes = payload.changes?.length ? payload.changes : await this.rescheduleChanges(projectId, payload.taskIds ?? []);
      if (!changes.length) return finish('failed', '조정할 일정이 없어요.');
      if (!body.confirm) {
        const milestones = await this.prisma.milestone.findMany({ where: { projectId }, orderBy: { date: 'asc' } });
        const lastEnd = changes.filter((c) => c.field === 'endDate').map((c) => c.to!).sort().at(-1);
        const ms = milestones.find((m) => lastEnd && m.date >= today());
        const keeps = ms && lastEnd ? (lastEnd <= ms.date ? ` 마일스톤(${ms.name} ${ms.date.slice(5).replace('-', '.')})은 지킬 수 있어요.` : ` 마일스톤(${ms.name} ${ms.date.slice(5).replace('-', '.')})을 넘겨요.`) : '';
        const tasksById = new Map((await this.tasks.all(projectId)).map((t) => [t.id, t]));
        const touched = [...new Set(changes.map((c) => c.taskId))].map((id) => tasksById.get(id)!).filter(Boolean);
        return finish('needs_confirmation', `Task ${touched.length}개의 일정이 바뀌어요.${keeps} 적용할까요?`, changes, {
          tasks: touched.map((t) => {
            const s = changes.find((c) => c.taskId === t.id && c.field === 'startDate');
            const e = changes.find((c) => c.taskId === t.id && (c.field === 'endDate' || c.field === 'expectedEndDate'));
            return { taskId: t.id, title: t.title, assigneeId: t.assigneeId, badge: `${(s?.to ?? t.startDate).slice(5).replace('-', '.')}~${(e?.to ?? t.endDate).slice(5).replace('-', '.')}` };
          }),
        });
      }
      this.access.check(ctx, 'project.gantt');
      await this.applyChanges(agentUser, projectId, changes);
      return finish('done', `일정 ${new Set(changes.map((c) => c.taskId)).size}건을 조정했어요.`, changes);
    }

    return finish('failed', `알 수 없는 제안이에요 (${action.type}).`);
  }

  /**
   * Agent action → POST {AGENT_URL}/v1/actions { projectId, confirm, action } with the 5-minute user token.
   * Its { status, message, changes } goes back to the browser as-is; message (if any) is stored in the conversation.
   */
  private async remoteAction(ctx: ProjectCtx, row: AgentAction, stored: Record<string, unknown>, confirm: boolean, req: Request) {
    const requestId = String(req.id ?? '');
    let res: globalThis.Response;
    try {
      res = await fetch(`${config.agentUrl}/v1/actions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${await this.agentToken(ctx)}`,
          'x-request-id': requestId,
          'x-internal-token': config.internalToken,
        },
        body: JSON.stringify({ projectId: ctx.project.id, requestId, confirm, action: stored }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new AppError(502, 'LLM_UNAVAILABLE', 'Agent 서버에 연결할 수 없어요');
    }
    if (!res.ok) throw new AppError(502, 'LLM_UNAVAILABLE', 'Agent가 동작을 처리하지 못했어요');
    const raw = (await res.json()) as Record<string, unknown>;
    const out = AgentActionResponse.parse(raw);
    await this.prisma.agentAction.update({ where: { id: row.id }, data: { status: out.status } });
    let reply = null;
    if (out.message?.content) {
      const origin = await this.prisma.agentMessage.findUniqueOrThrow({ where: { id: row.messageId }, select: { conversationId: true } });
      reply = await this.saveReply(ctx, origin.conversationId, {
        content: out.message.content,
        model: out.message.model ?? null,
        tasks: out.message.tasks,
        actions: out.message.actions,
      });
    }
    return { ...raw, status: out.status, message: raw.message ?? null, changes: out.changes, reply };
  }

  /**
   * For each delayed task (n days): shift not-done successors by n days. Successors = tasks that depend on it,
   * plus later tasks of the same assignee (start after its planned end). Pure calculation, nothing saved.
   */
  private async rescheduleChanges(projectId: string, taskIds: string[]): Promise<Change[]> {
    const all = await this.tasks.all(projectId);
    const shift = new Map<string, number>();
    for (const d of all.filter((t) => taskIds.includes(t.id) && t.isDelayed)) {
      const succ = all.filter((t) => t.status !== 'done' && t.id !== d.id && (t.dependsOn.includes(d.id) || (t.assigneeId === d.assigneeId && t.startDate > d.endDate)));
      for (const s of succ) shift.set(s.id, Math.max(shift.get(s.id) ?? 0, d.delayDays));
    }
    const changes: Change[] = [];
    for (const [id, n] of shift) {
      const t = all.find((x) => x.id === id)!;
      changes.push({ taskId: id, field: 'startDate', from: t.startDate, to: addDays(t.startDate, n) });
      changes.push({ taskId: id, field: 'endDate', from: t.endDate, to: addDays(t.endDate, n) });
    }
    return changes;
  }

  private async applyChanges(actor: AuthUser, projectId: string, changes: Change[]) {
    const byTask = new Map<string, Change[]>();
    for (const c of changes) byTask.set(c.taskId, [...(byTask.get(c.taskId) ?? []), c]);
    for (const [taskId, cs] of byTask) {
      const t = await this.prisma.task.findFirst({ where: { id: taskId, projectId } });
      if (!t) continue;
      const data: Record<string, string | null> = {};
      for (const c of cs) data[c.field] = c.to;
      const start = (data.startDate as string) ?? t.startDate;
      const end = (data.endDate as string) ?? t.endDate;
      let expected = 'expectedEndDate' in data ? data.expectedEndDate : t.expectedEndDate;
      if (expected && expected <= end) expected = null;
      await this.prisma.task.update({ where: { id: taskId }, data: { startDate: start, endDate: end, expectedEndDate: expected } });
      await this.outbox.task(taskId);
      const span = (a: string, b: string) => `${a.slice(5).replace('-', '.')}~${b.slice(5).replace('-', '.')}`;
      await this.activity.log({
        projectId,
        taskId,
        type: 'date_changed',
        actor,
        text: `${actorLabel(actor)}이 기간을 ${span(t.startDate, t.endDate)} → ${span(start, end)}(으)로 바꿨어요`,
        payload: { from: { startDate: t.startDate, endDate: t.endDate, expectedEndDate: t.expectedEndDate }, to: { startDate: start, endDate: end, expectedEndDate: expected } },
      });
      this.events.emit({ projectId, type: 'task.updated', data: await this.tasks.dto(taskId) });
    }
  }
}

function chunks(s: string, size = 12) {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
  return out;
}
