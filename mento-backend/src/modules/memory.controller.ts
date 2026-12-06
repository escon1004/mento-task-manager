import { Body, Controller, Delete, Get, HttpCode, Param, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, requireWorkspaceAdmin, type AuthUser } from '../common/auth';
import { ts } from '../common/dates';
import { Errors } from '../common/errors';
import { Doc, zp } from '../common/zod';
import { S } from '../domain/schemas';
import { SearchService } from '../search/search.service';
import { MemoryService } from '../services/memory.service';
import { PrismaService } from '../services/prisma.service';

const Scope = z.enum(['user', 'project']);
const ListQuery = z.object({
  projectId: z.string().optional(),
  scope: Scope.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  ids: z
    .string()
    .optional()
    .transform((v) => v?.split(',').map((x) => x.trim()).filter(Boolean))
    .describe('comma list: only these memories (invisible ones are dropped)'),
});
const SearchQuery = z.object({
  q: z.string().trim().min(1).max(200),
  projectId: z.string().optional(),
  scope: Scope.optional(),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});
const AgentSettingsBody = z.object({ memoryEnabled: z.boolean(), baseUpdatedAt: z.string().nullable() });

/**
 * Agent long-term memory (설정 > 메모리 / Agent 패널). Visibility: own user memories + project memories of my projects.
 * source.conversationId/Title are null unless the source conversation is the caller's own.
 */
@ApiTags('agent')
@ApiBearerAuth()
@Controller('agent/memories')
export class MemoriesController {
  constructor(
    private readonly memory: MemoryService,
    private readonly search: SearchService,
  ) {}

  @Get()
  @Doc({ summary: '기억 목록 — 최신순, 커서. counts는 scope 필터와 무관한 전체 수', query: ListQuery, response: S.MemoryPage })
  list(@CurrentUser() u: AuthUser, @Query(zp(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.memory.list(u, q);
  }

  @Get('search')
  @Doc({ summary: '기억 검색 — Qdrant mento_memories(dense+BM25), 없으면 SQLite. MCP search_memories용', query: SearchQuery, response: S.MemorySearch })
  async searchMemories(@CurrentUser() u: AuthUser, @Query(zp(SearchQuery)) q: z.infer<typeof SearchQuery>) {
    const items = await this.memory.searchItems(u, q.q, q);
    return { mode: await this.search.memoryMode(u.workspaceId), items, nextCursor: null, counts: await this.memory.counts(u, q.projectId) };
  }

  @Delete(':memoryId')
  @HttpCode(204)
  @Doc({ summary: '기억 삭제 — 내 개인 기억, 또는 task.editAll이 있는 프로젝트의 프로젝트 기억', status: 204 })
  async remove(@CurrentUser() u: AuthUser, @Param('memoryId') id: string) {
    await this.memory.remove(u, id);
  }
}

@ApiTags('agent')
@ApiBearerAuth()
@Controller('agent/conversations')
export class ConversationsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get(':conversationId')
  @Doc({ summary: '대화 한 건 (기억 출처 링크용) — 내 대화만, 아니면 404', response: S.AgentConversation })
  async get(@CurrentUser() u: AuthUser, @Param('conversationId') id: string) {
    const c = await this.prisma.agentConversation.findFirst({ where: { id, userId: u.id, project: { workspaceId: u.workspaceId } } });
    if (!c) throw Errors.notFound('대화');
    return { id: c.id, projectId: c.projectId, title: c.title, lastMessageAt: ts(c.lastMessageAt)!, createdAt: ts(c.createdAt)! };
  }
}

@ApiTags('settings')
@ApiBearerAuth()
@Controller('settings/agent')
export class AgentSettingsController {
  constructor(private readonly prisma: PrismaService) {}

  private async dto(workspaceId: string) {
    const w = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    const by = w.agentSettingsUpdatedById ? await this.prisma.user.findUnique({ where: { id: w.agentSettingsUpdatedById }, select: { id: true, name: true } }) : null;
    return { memoryEnabled: w.memoryEnabled, updatedAt: ts(w.agentSettingsUpdatedAt), updatedBy: by };
  }

  @Get()
  @Doc({ summary: 'Agent 설정 — 장기 기억 사용 여부', response: S.AgentSettings })
  get(@CurrentUser() u: AuthUser) {
    return this.dto(u.workspaceId);
  }

  @Put()
  @Doc({ summary: 'Agent 설정 저장 — workspace admin, baseUpdatedAt 충돌 시 409 + latest', permission: 'workspace admin', body: AgentSettingsBody, response: S.AgentSettings })
  async put(@CurrentUser() u: AuthUser, @Body(zp(AgentSettingsBody)) body: z.infer<typeof AgentSettingsBody>) {
    requireWorkspaceAdmin(u);
    const cur = await this.dto(u.workspaceId);
    if (cur.updatedAt && cur.updatedAt !== body.baseUpdatedAt) throw Errors.conflict('다른 사람이 먼저 설정을 바꿨어요', { latest: cur });
    await this.prisma.workspace.update({
      where: { id: u.workspaceId },
      data: { memoryEnabled: body.memoryEnabled, agentSettingsUpdatedAt: new Date(), agentSettingsUpdatedById: u.id },
    });
    return this.dto(u.workspaceId);
  }
}
