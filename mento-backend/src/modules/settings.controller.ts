import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { LlmConfig } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, Internal, requireWorkspaceAdmin, type AuthUser } from '../common/auth';
import { ts } from '../common/dates';
import { AppError, Errors } from '../common/errors';
import { Doc, zp } from '../common/zod';
import { S } from '../domain/schemas';
import { LlmService, UpstreamError } from '../services/llm.service';
import { PrismaService } from '../services/prisma.service';
import { encrypt } from '../services/llm.service';
import { SearchService } from '../search/search.service';

const zBaseUrl = z
  .string()
  .trim()
  .regex(/^https?:\/\//, 'http:// 또는 https://로 시작해야 해요')
  .max(500)
  .transform((s) => s.replace(/\/+$/, ''));
const PROVIDERS = ['openai', 'azure', 'openrouter', 'ollama', 'vllm', 'lmstudio', 'custom'] as const;

const SaveBody = z.object({
  chat: z.object({
    provider: z.enum(PROVIDERS).default('custom'),
    baseUrl: zBaseUrl,
    apiKey: z.string().max(500).optional().describe('omit = keep, "" = delete'),
    model: z.string().trim().min(1).max(200),
    temperature: z.number().min(0).max(2).default(0.2),
    maxTokens: z.number().int().min(1).max(200000).default(4096),
  }),
  embedding: z
    .object({
      sameAsChat: z.boolean(),
      baseUrl: zBaseUrl.nullable().optional(),
      apiKey: z.string().max(500).optional(),
      model: z.string().trim().min(1).max(200),
      dimension: z.number().int().positive().nullable().optional(),
    })
    .refine((e) => e.sameAsChat || !!e.baseUrl, { message: '임베딩 서버 주소를 입력해 주세요', path: ['baseUrl'] }),
  baseUpdatedAt: z.string().nullable(),
});

const TestBody = z.object({
  target: z.enum(['chat', 'embedding']),
  sameAsChat: z.boolean().optional(),
  baseUrl: zBaseUrl.optional(),
  apiKey: z.string().max(500).optional().describe('omit = use the saved key'),
  model: z.string().trim().min(1).max(200),
  chatBaseUrl: zBaseUrl.optional().describe('alias: chat address for an embedding test with sameAsChat (default: baseUrl)'),
  chatApiKey: z.string().max(500).optional().describe('alias: chat key for an embedding test with sameAsChat (default: apiKey)'),
});
const ModelsBody = z.object({ target: z.enum(['chat', 'embedding']).default('chat'), baseUrl: zBaseUrl.optional(), apiKey: z.string().max(500).optional() });
const ModelsQuery = z.object({ target: z.enum(['chat', 'embedding']).default('chat') });

@ApiTags('settings')
@ApiBearerAuth()
@Controller('settings/llm')
export class SettingsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
    private readonly search: SearchService,
  ) {}

  private async dto(c: LlmConfig | null, isAdmin: boolean) {
    const updatedBy = c?.updatedById ? await this.prisma.user.findUnique({ where: { id: c.updatedById }, select: { id: true, name: true } }) : null;
    const same = c?.embSameAsChat ?? true;
    return {
      chat: {
        provider: c?.chatProvider ?? 'custom',
        baseUrl: c?.chatBaseUrl ?? null,
        hasApiKey: !!c?.chatApiKeyEnc,
        apiKeyLast4: isAdmin ? (c?.chatApiKeyLast4 ?? null) : null,
        model: c?.chatModel ?? null,
        temperature: c?.chatTemperature ?? 0.2,
        maxTokens: c?.chatMaxTokens ?? 4096,
      },
      embedding: {
        sameAsChat: same,
        baseUrl: same ? null : (c?.embBaseUrl ?? null),
        hasApiKey: same ? false : !!c?.embApiKeyEnc,
        apiKeyLast4: same || !isAdmin ? null : (c?.embApiKeyLast4 ?? null),
        model: c?.embModel ?? null,
        dimension: c?.embDimension ?? null,
      },
      updatedAt: ts(c?.updatedAt),
      updatedBy,
    };
  }

  @Get()
  @Doc({ summary: 'LLM 설정 조회 (14.1) — 키 원문은 절대 보내지 않음, admin 아니면 last4도 null', response: S.LlmSettings })
  async get(@CurrentUser() u: AuthUser) {
    return this.dto(await this.llm.get(u.workspaceId), u.workspaceRole === 'admin');
  }

  @Put()
  @Doc({ summary: 'LLM 설정 저장 (14.2) — 임베딩 model/dimension이 바뀌면 재색인 job(queued)', permission: 'workspace admin', body: SaveBody, response: S.LlmSettingsSaved })
  async save(@CurrentUser() u: AuthUser, @Body(zp(SaveBody)) body: z.infer<typeof SaveBody>) {
    requireWorkspaceAdmin(u);
    const cur = await this.llm.get(u.workspaceId);
    if (cur && body.baseUpdatedAt && ts(cur.updatedAt)! > body.baseUpdatedAt) {
      throw Errors.conflict('다른 사람이 먼저 설정을 바꿨어요', { latest: await this.dto(cur, true) });
    }
    if (cur && !body.baseUpdatedAt) throw Errors.conflict('baseUpdatedAt이 필요해요', { latest: await this.dto(cur, true) });

    const keyFields = (k: string | undefined, enc: string | null | undefined, last4: string | null | undefined) =>
      k === undefined ? { enc: enc ?? null, last4: last4 ?? null } : k === '' ? { enc: null, last4: null } : { enc: encrypt(k), last4: k.slice(-4) };
    const chatKey = keyFields(body.chat.apiKey, cur?.chatApiKeyEnc, cur?.chatApiKeyLast4);
    const same = body.embedding.sameAsChat;
    const embKey = same ? { enc: null, last4: null } : keyFields(body.embedding.apiKey, cur?.embApiKeyEnc, cur?.embApiKeyLast4);
    const dimension = body.embedding.dimension === undefined ? (cur?.embDimension ?? null) : body.embedding.dimension;

    const data = {
      chatProvider: body.chat.provider,
      chatBaseUrl: body.chat.baseUrl,
      chatApiKeyEnc: chatKey.enc,
      chatApiKeyLast4: chatKey.last4,
      chatModel: body.chat.model,
      chatTemperature: body.chat.temperature,
      chatMaxTokens: body.chat.maxTokens,
      embSameAsChat: same,
      embBaseUrl: same ? null : (body.embedding.baseUrl ?? null),
      embApiKeyEnc: embKey.enc,
      embApiKeyLast4: embKey.last4,
      embModel: body.embedding.model,
      embDimension: dimension,
      updatedById: u.id,
    };
    const saved = await this.prisma.llmConfig.upsert({ where: { workspaceId: u.workspaceId }, create: { workspaceId: u.workspaceId, ...data }, update: data });

    const reindexRequired = !!cur?.embModel && (cur.embModel !== saved.embModel || (cur.embDimension ?? null) !== (saved.embDimension ?? null));
    // embedding changed → rebuild the Qdrant collections (blue/green). A first-time embedding setup is handled by the
    // search worker's dense backfill (sparse-only points get their dense vectors), so no job is needed for it.
    const jobId = reindexRequired ? await this.search.startReindex(u.workspaceId, 'llm') : null;
    const settings = await this.dto(saved, true);
    // flat fields kept for spec §14.2 clients; frontend LlmSaveResult reads `settings`
    return { ...settings, settings, reindex: { required: reindexRequired, jobId } };
  }

  @Post('test')
  @HttpCode(200)
  @Doc({ summary: '연결 테스트 (14.3) — 저장 전 값으로, 실패해도 200 + ok:false', permission: 'workspace admin', body: TestBody, response: S.LlmTest })
  async test(@CurrentUser() u: AuthUser, @Body(zp(TestBody)) body: z.infer<typeof TestBody>) {
    requireWorkspaceAdmin(u);
    const saved = this.llm.resolve(await this.llm.get(u.workspaceId));
    try {
      if (body.target === 'chat') {
        const baseUrl = body.baseUrl ?? saved.chat.baseUrl;
        if (!baseUrl) throw new UpstreamError('INVALID_URL', '서버 주소를 입력해 주세요');
        const r = await this.llm.testChat(baseUrl, body.apiKey ?? saved.chat.apiKey, body.model);
        return { ok: true, latencyMs: r.latencyMs, toolCalling: r.toolCalling, dimension: null, error: null };
      }
      const useChat = body.sameAsChat ?? false;
      // spec LlmTestInput sends the chat address/key as baseUrl/apiKey when sameAsChat; chatBaseUrl/chatApiKey kept as aliases
      const baseUrl = useChat ? (body.chatBaseUrl ?? body.baseUrl ?? saved.chat.baseUrl) : (body.baseUrl ?? saved.embedding.baseUrl);
      const apiKey = useChat
        ? (body.chatApiKey ?? body.apiKey ?? saved.chat.apiKey)
        : (body.apiKey ?? (saved.embedding.sameAsChat ? null : saved.embedding.apiKey));
      if (!baseUrl) throw new UpstreamError('INVALID_URL', '서버 주소를 입력해 주세요');
      const r = await this.llm.testEmbedding(baseUrl, apiKey, body.model);
      return { ok: true, latencyMs: r.latencyMs, toolCalling: null, dimension: r.dimension, error: null };
    } catch (e) {
      if (e instanceof UpstreamError) return { ok: false, latencyMs: null, toolCalling: null, dimension: null, error: { code: e.code, message: e.message } };
      throw e;
    }
  }

  private async listModels(u: AuthUser, target: 'chat' | 'embedding', baseUrlArg?: string, apiKeyArg?: string) {
    requireWorkspaceAdmin(u);
    const saved = this.llm.resolve(await this.llm.get(u.workspaceId));
    const baseUrl = baseUrlArg ?? (target === 'chat' ? saved.chat.baseUrl : saved.embedding.baseUrl);
    const apiKey = apiKeyArg ?? (target === 'chat' ? saved.chat.apiKey : saved.embedding.apiKey);
    if (!baseUrl) throw Errors.validation('서버 주소를 입력해 주세요', [{ field: 'baseUrl', reason: 'REQUIRED' }]);
    try {
      return { models: await this.llm.models(baseUrl, apiKey) };
    } catch (e) {
      if (e instanceof UpstreamError) throw new AppError(502, e.code, e.message);
      throw e;
    }
  }

  @Get('models')
  @Doc({ summary: '모델 목록 (14.4, 저장된 값)', permission: 'workspace admin', query: ModelsQuery, response: S.LlmModels })
  async modelsGet(@CurrentUser() u: AuthUser, @Query(zp(ModelsQuery)) q: z.infer<typeof ModelsQuery>) {
    return this.listModels(u, q.target);
  }

  @Post('models')
  @HttpCode(200)
  @Doc({ summary: '모델 목록 (14.4, 저장 전 값) — 실패 시 502 + error.code', permission: 'workspace admin', body: ModelsBody, response: S.LlmModels })
  async modelsPost(@CurrentUser() u: AuthUser, @Body(zp(ModelsBody)) body: z.infer<typeof ModelsBody>) {
    return this.listModels(u, body.target, body.baseUrl, body.apiKey);
  }

  @Get('reindex/:jobId')
  @Doc({ summary: '재색인 상태 (14.5)', response: S.ReindexJob })
  async reindex(@Param('jobId') jobId: string) {
    const j = await this.prisma.reindexJob.findUnique({ where: { id: jobId } });
    if (!j) throw Errors.notFound('재색인 작업');
    return { status: j.status, processed: j.processed, total: j.total, startedAt: ts(j.startedAt), finishedAt: ts(j.finishedAt) };
  }
}

@ApiTags('internal')
@Controller('internal')
export class InternalController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
  ) {}

  @Internal()
  @Get('llm-config')
  @Doc({
    summary: '[internal] 복호화된 LLM 설정 — mento-agent 전용. X-Internal-Token 또는 Authorization: Bearer <INTERNAL_TOKEN>',
    description: 'workspaceId 생략 시 첫 워크스페이스 (데모는 하나). 설정이 없으면 chat.baseUrl/model = null',
  })
  async llmConfig(@Query('workspaceId') workspaceId?: string) {
    const ws = workspaceId ? { id: workspaceId } : await this.prisma.workspace.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } });
    if (!ws) throw Errors.notFound('워크스페이스');
    return { workspaceId: ws.id, ...this.llm.resolve(await this.llm.get(ws.id)) };
  }
}
