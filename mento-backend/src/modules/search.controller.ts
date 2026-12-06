import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { SearchConfig } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, requireWorkspaceAdmin, type AuthUser } from '../common/auth';
import { ts } from '../common/dates';
import { Errors } from '../common/errors';
import { TASK_STATUSES } from '../common/enums';
import { Doc, zp } from '../common/zod';
import { S } from '../domain/schemas';
import { SearchService } from '../search/search.service';
import { AccessService } from '../services/access.service';
import { decrypt, encrypt } from '../services/llm.service';
import { PrismaService } from '../services/prisma.service';

const MODES = ['hybrid', 'semantic', 'keyword'] as const;
const zUrl = z
  .string()
  .trim()
  .regex(/^https?:\/\//, 'http:// 또는 https://로 시작해야 해요')
  .max(500)
  .transform((s) => s.replace(/\/+$/, ''));
const zCollection = z.string().trim().regex(/^[A-Za-z0-9_-]{1,60}$/, '영문, 숫자, _, - 만 쓸 수 있어요');

const SaveBody = z.object({
  qdrant: z.object({ url: zUrl, apiKey: z.string().max(500).optional().describe('omit = keep, "" = delete'), collection: zCollection }),
  search: z.object({
    defaultMode: z.enum(MODES),
    sources: z.object({ task: z.boolean(), checklist: z.boolean(), comment: z.boolean() }),
    tokenizer: z.enum(['ko_bigram', 'whitespace']),
    candidates: z.number().int().min(10).max(200),
  }),
  baseUpdatedAt: z.string().nullable(),
});
const TestBody = z.object({ url: zUrl, apiKey: z.string().max(500).optional().describe('omit = saved key'), collection: zCollection.optional() });
const TaskSearchQuery = z.object({
  q: z.string().trim().min(1).max(200),
  mode: z.enum(['auto', ...MODES]).default('auto'),
  source: z.enum(['tasks', 'comments', 'all']).default('all'),
  status: z.enum(TASK_STATUSES).optional(),
  assigneeId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/** 설정 > 검색 (Qdrant hybrid search). Read: any workspace user (key last4 only for admins). Write: workspace admin (workspace.settings). */
@ApiTags('settings')
@ApiBearerAuth()
@Controller('settings/search')
export class SearchSettingsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly search: SearchService,
  ) {}

  private async dto(cfg: SearchConfig, isAdmin: boolean) {
    const by = cfg.updatedById ? await this.prisma.user.findUnique({ where: { id: cfg.updatedById }, select: { id: true, name: true } }) : null;
    const index = await this.search.indexStatus(cfg.workspaceId);
    return {
      qdrant: {
        url: this.search.qdrantUrl(cfg),
        hasApiKey: !!cfg.qdrantApiKeyEnc,
        apiKeyLast4: isAdmin ? (cfg.qdrantApiKeyLast4 ?? null) : null,
        collection: cfg.collection,
      },
      search: {
        defaultMode: cfg.defaultMode as (typeof MODES)[number],
        sources: { task: cfg.sourceTask, checklist: cfg.sourceChecklist, comment: cfg.sourceComment },
        tokenizer: cfg.tokenizer as 'ko_bigram' | 'whitespace',
        candidates: cfg.candidates,
      },
      index: { ...index, collection: index.collection ?? `${index.alias}_v0` },
      // never-saved settings report null so the first PUT may send baseUpdatedAt: null
      updatedAt: cfg.updatedById ? ts(cfg.updatedAt) : null,
      updatedBy: by,
    };
  }

  @Get()
  @Doc({ summary: '검색 설정 + 색인 상태', response: S.SearchSettings })
  async get(@CurrentUser() u: AuthUser) {
    return this.dto(await this.search.config(u.workspaceId), u.workspaceRole === 'admin');
  }

  @Put()
  @Doc({
    summary: '검색 설정 저장 — 컬렉션·토크나이저·포함 범위가 바뀌면 재색인 job',
    permission: 'workspace admin (workspace.settings)',
    body: SaveBody,
    response: S.SearchSaveResult,
  })
  async save(@CurrentUser() u: AuthUser, @Body(zp(SaveBody)) body: z.infer<typeof SaveBody>) {
    requireWorkspaceAdmin(u);
    const cur = await this.search.config(u.workspaceId);
    const curUpdatedAt = cur.updatedById ? ts(cur.updatedAt) : null;
    if (curUpdatedAt && curUpdatedAt !== body.baseUpdatedAt) throw Errors.conflict('다른 사람이 먼저 설정을 바꿨어요', { latest: await this.dto(cur, true) });

    const k = body.qdrant.apiKey;
    const key = k === undefined ? { enc: cur.qdrantApiKeyEnc, last4: cur.qdrantApiKeyLast4 } : k === '' ? { enc: null, last4: null } : { enc: encrypt(k), last4: k.slice(-4) };
    const saved = await this.prisma.searchConfig.update({
      where: { workspaceId: u.workspaceId },
      data: {
        qdrantUrl: body.qdrant.url,
        qdrantApiKeyEnc: key.enc,
        qdrantApiKeyLast4: key.last4,
        collection: body.qdrant.collection,
        defaultMode: body.search.defaultMode,
        sourceTask: body.search.sources.task,
        sourceChecklist: body.search.sources.checklist,
        sourceComment: body.search.sources.comment,
        tokenizer: body.search.tokenizer,
        candidates: body.search.candidates,
        updatedById: u.id,
      },
    });
    const required =
      cur.collection !== saved.collection ||
      cur.tokenizer !== saved.tokenizer ||
      cur.sourceTask !== saved.sourceTask ||
      cur.sourceChecklist !== saved.sourceChecklist ||
      cur.sourceComment !== saved.sourceComment ||
      this.search.qdrantUrl(cur) !== this.search.qdrantUrl(saved) ||
      (decrypt(cur.qdrantApiKeyEnc) ?? null) !== (decrypt(saved.qdrantApiKeyEnc) ?? null);
    const jobId = required ? await this.search.startReindex(u.workspaceId, 'settings') : null;
    return { settings: await this.dto(saved, true), reindex: { required, jobId } };
  }

  @Post('test')
  @HttpCode(200)
  @Doc({ summary: 'Qdrant 연결 테스트 — 저장 전 값, 실패해도 200 + ok:false', permission: 'workspace admin', body: TestBody, response: S.SearchTest })
  async test(@CurrentUser() u: AuthUser, @Body(zp(TestBody)) body: z.infer<typeof TestBody>) {
    requireWorkspaceAdmin(u);
    const cfg = await this.search.config(u.workspaceId);
    return this.search.test(body.url, body.apiKey !== undefined ? body.apiKey || null : decrypt(cfg.qdrantApiKeyEnc));
  }

  @Post('reindex')
  @HttpCode(202)
  @Doc({ summary: '전체 재색인 — 새 컬렉션(v+1)을 만들고 alias 교체', permission: 'workspace admin', response: S.ReindexStarted, status: 202 })
  async reindex(@CurrentUser() u: AuthUser) {
    requireWorkspaceAdmin(u);
    return { jobId: await this.search.startReindex(u.workspaceId, 'manual') };
  }

  @Get('reindex/:jobId')
  @Doc({ summary: '재색인 진행 상태', response: S.ReindexJob })
  async job(@Param('jobId') jobId: string) {
    const j = await this.prisma.reindexJob.findUnique({ where: { id: jobId } });
    if (!j) throw Errors.notFound('재색인 작업');
    return { status: j.status, processed: j.processed, total: j.total, startedAt: ts(j.startedAt), finishedAt: ts(j.finishedAt), error: j.error ?? null };
  }
}

@ApiTags('tasks')
@ApiBearerAuth()
@Controller('projects/:projectId/tasks/search')
export class TaskSearchController {
  constructor(
    private readonly access: AccessService,
    private readonly search: SearchService,
  ) {}

  @Get()
  @Doc({
    summary: 'Task 검색 (hybrid: Qdrant dense + BM25, RRF, taskId로 묶음)',
    description:
      'mode=auto는 설정의 기본 방식. 임베딩 설정이 없으면 keyword(BM25)만, Qdrant가 꺼져 있으면 SQLite 검색으로 대체하고 mode=keyword로 답합니다. source=tasks|comments|all.',
    permission: 'view.boards',
    query: TaskSearchQuery,
    response: S.TaskSearchResult,
  })
  async searchTasks(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Query(zp(TaskSearchQuery)) q: z.infer<typeof TaskSearchQuery>) {
    await this.access.require(u, projectId, 'view.boards');
    const { fallback: _f, ...r } = await this.search.searchTasks(u.workspaceId, projectId, q.q, q);
    return r;
  }
}
