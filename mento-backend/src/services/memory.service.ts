import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { AgentMemory, Prisma } from '@prisma/client';
import { config } from '../config';
import type { AuthUser } from '../common/auth';
import { ts } from '../common/dates';
import type { Role } from '../common/enums';
import { Errors } from '../common/errors';
import { OutboxService } from '../search/outbox.service';
import { SearchService } from '../search/search.service';
import { AccessService } from './access.service';
import { PrismaService } from './prisma.service';

export type MemoryScope = 'user' | 'project';
export type MemoryKind = 'preference' | 'decision' | 'fact';
export const MEMORY_KINDS = ['preference', 'decision', 'fact'] as const;

export interface MemoryCandidate {
  scope: MemoryScope;
  kind: MemoryKind;
  text: string;
}

/**
 * Agent long-term memory. Visibility: (scope=user AND owner=me) OR (scope=project AND project ∈ my projects).
 * Delete: own user memories; project memories need task.editAll in that project.
 */
@Injectable()
export class MemoryService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Memory');
  private timer: NodeJS.Timeout | null = null;

  /** retention runs at startup and then daily (no-op while DEMO_TODAY is set) */
  onApplicationBootstrap() {
    const run = () => this.retention().catch((e) => this.log.error(e));
    void run();
    this.timer = setInterval(run, 24 * 3600_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly search: SearchService,
    private readonly outbox: OutboxService,
  ) {}

  async enabled(workspaceId: string) {
    return (await this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { memoryEnabled: true } }))?.memoryEnabled ?? true;
  }

  /** project id → my role, for every project I belong to */
  private async myRoles(user: AuthUser) {
    const ms = await this.prisma.projectMember.findMany({ where: { userId: user.id, project: { workspaceId: user.workspaceId } }, select: { projectId: true, role: true } });
    return new Map(ms.map((m) => [m.projectId, m.role as Role]));
  }

  private async editAllProjects(user: AuthUser, roles: Map<string, Role>) {
    const out = new Set<string>();
    for (const [pid, role] of roles) if ((await this.access.permsOf(pid, role)).has('task.editAll')) out.add(pid);
    return out;
  }

  private async scopeWhere(user: AuthUser, projectId: string | undefined, scope: MemoryScope | undefined): Promise<{ where: Prisma.AgentMemoryWhereInput; projectIds: string[]; roles: Map<string, Role> }> {
    const roles = await this.myRoles(user);
    if (projectId && !roles.has(projectId)) throw Errors.notFound('프로젝트');
    const projectIds = projectId ? [projectId] : [...roles.keys()];
    const or: Prisma.AgentMemoryWhereInput[] = [];
    if (scope !== 'project') or.push({ scope: 'user', userId: user.id });
    if (scope !== 'user' && projectIds.length) or.push({ scope: 'project', projectId: { in: projectIds } });
    return { where: { workspaceId: user.workspaceId, OR: or.length ? or : [{ id: '__none__' }] }, projectIds, roles };
  }

  private async toDtos(user: AuthUser, rows: AgentMemory[], roles: Map<string, Role>) {
    const editAll = await this.editAllProjects(user, roles);
    const convIds = [...new Set(rows.map((r) => r.sourceConversationId).filter((x): x is string => !!x))];
    // only the caller's own conversations are revealed (project memories can come from a teammate's private chat)
    const convs = new Map(
      (await this.prisma.agentConversation.findMany({ where: { id: { in: convIds }, userId: user.id }, select: { id: true, title: true } })).map((c) => [c.id, c.title]),
    );
    return rows.map((m) => ({
      id: m.id,
      scope: m.scope as MemoryScope,
      kind: m.kind as MemoryKind,
      text: m.text,
      projectId: m.projectId ?? null,
      source: {
        conversationId: m.sourceConversationId && convs.has(m.sourceConversationId) ? m.sourceConversationId : null,
        conversationTitle: m.sourceConversationId ? (convs.get(m.sourceConversationId) ?? null) : null,
        messageId: m.sourceConversationId && convs.has(m.sourceConversationId) ? (m.sourceMessageId ?? null) : null,
        projectId: m.projectId ?? null,
        createdAt: ts(m.createdAt)!,
      },
      createdAt: ts(m.createdAt)!,
      lastUsedAt: ts(m.lastUsedAt),
      canDelete: m.scope === 'user' ? m.userId === user.id : !!m.projectId && editAll.has(m.projectId),
    }));
  }

  async list(user: AuthUser, q: { projectId?: string; scope?: MemoryScope; cursor?: string; limit: number; ids?: string[] }) {
    const scoped = await this.scopeWhere(user, q.projectId, q.scope);
    const roles = scoped.roles;
    // ids=a,b,c: only those, still limited to what the caller can see
    const where: Prisma.AgentMemoryWhereInput = q.ids?.length ? { AND: [scoped.where, { id: { in: q.ids } }] } : scoped.where;
    const all = await this.scopeWhere(user, q.projectId, undefined);
    const cursor = q.cursor ? await this.prisma.agentMemory.findUnique({ where: { id: q.cursor } }) : null;
    const rows = await this.prisma.agentMemory.findMany({
      where: { AND: [where, cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
    });
    const page = rows.slice(0, q.limit);
    const [user_, project] = await Promise.all([
      this.prisma.agentMemory.count({ where: { AND: [all.where, { scope: 'user' }] } }),
      this.prisma.agentMemory.count({ where: { AND: [all.where, { scope: 'project' }] } }),
    ]);
    return {
      items: await this.toDtos(user, page, roles),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
      counts: { all: user_ + project, user: user_, project },
    };
  }

  async counts(user: AuthUser, projectId?: string) {
    const all = await this.scopeWhere(user, projectId, undefined);
    const [u, p] = await Promise.all([
      this.prisma.agentMemory.count({ where: { AND: [all.where, { scope: 'user' }] } }),
      this.prisma.agentMemory.count({ where: { AND: [all.where, { scope: 'project' }] } }),
    ]);
    return { all: u + p, user: u, project: p };
  }

  async searchItems(user: AuthUser, query: string, q: { projectId?: string; scope?: MemoryScope; limit: number }) {
    const { projectIds, roles } = await this.scopeWhere(user, q.projectId, q.scope);
    const hits = await this.search.searchMemoryIds(user.workspaceId, user.id, projectIds, query, { scope: q.scope, limit: q.limit });
    const rows = await this.prisma.agentMemory.findMany({ where: { id: { in: hits.map((h) => h.id) }, workspaceId: user.workspaceId } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    // re-check visibility on the DB rows (index payload could be stale)
    const visible = hits
      .map((h) => byId.get(h.id))
      .filter((m): m is AgentMemory => !!m && ((m.scope === 'user' && m.userId === user.id) || (m.scope === 'project' && !!m.projectId && projectIds.includes(m.projectId))));
    const dtos = await this.toDtos(user, visible, roles);
    return dtos.map((d) => ({ ...d, score: Number((hits.find((h) => h.id === d.id)?.score ?? 0).toFixed(4)) }));
  }

  async remove(user: AuthUser, id: string) {
    const m = await this.prisma.agentMemory.findUnique({ where: { id } });
    const roles = await this.myRoles(user);
    const visible = m && m.workspaceId === user.workspaceId && ((m.scope === 'user' && m.userId === user.id) || (m.scope === 'project' && !!m.projectId && roles.has(m.projectId)));
    if (!m || !visible) throw Errors.notFound('기억');
    if (m.scope === 'project') {
      const perms = await this.access.permsOf(m.projectId!, roles.get(m.projectId!)!);
      if (!perms.has('task.editAll')) throw Errors.forbidden('task.editAll', '프로젝트 기억은 매니저 이상만 지울 수 있어요');
    }
    await this.prisma.agentMemory.delete({ where: { id } });
    await this.outbox.enqueue('memory', id, 'delete');
  }

  /** Top memories for the agent context (empty when memory is off). Marks nothing; usedMemoryIds come back from the agent. */
  async contextMemories(user: AuthUser, projectId: string, query: string, limit = 5) {
    if (!(await this.enabled(user.workspaceId))) return [];
    const hits = await this.search.searchMemoryIds(user.workspaceId, user.id, [projectId], query, { limit });
    const rows = await this.prisma.agentMemory.findMany({ where: { id: { in: hits.map((h) => h.id) } } });
    return hits
      .map((h) => rows.find((r) => r.id === h.id))
      .filter((m): m is AgentMemory => !!m)
      .map((m) => ({ id: m.id, scope: m.scope, kind: m.kind, text: m.text }));
  }

  async markUsed(user: AuthUser, ids: string[]) {
    if (!ids.length) return;
    await this.prisma.agentMemory.updateMany({ where: { id: { in: ids }, workspaceId: user.workspaceId }, data: { lastUsedAt: new Date() } });
  }

  /**
   * Store memory candidates from an agent reply. Project scope without task.editAll → downgraded to user scope.
   * A memory in the same scope with dense similarity ≥ 0.9 (or same text) is updated instead of duplicated.
   */
  async storeCandidates(user: AuthUser, projectId: string, candidates: MemoryCandidate[], source: { conversationId: string; messageId: string }, canProjectMemory: boolean) {
    if (!candidates.length || !(await this.enabled(user.workspaceId))) return [];
    const stored: string[] = [];
    for (const c of candidates) {
      const text = c.text.trim().slice(0, 500);
      if (!text || looksSensitive(text)) continue;
      const scope: MemoryScope = c.scope === 'project' && canProjectMemory ? 'project' : 'user';
      const kind = (MEMORY_KINDS as readonly string[]).includes(c.kind) ? c.kind : 'fact';
      const target = { scope, userId: user.id, projectId: scope === 'project' ? projectId : projectId, text };
      const existing = await this.search.findSimilarMemory(user.workspaceId, { ...target, projectId: scope === 'project' ? projectId : null });
      const row = existing
        ? await this.prisma.agentMemory.update({ where: { id: existing }, data: { text, kind, searchText: text.toLowerCase(), sourceConversationId: source.conversationId, sourceMessageId: source.messageId } })
        : await this.prisma.agentMemory.create({
            data: {
              workspaceId: user.workspaceId,
              userId: user.id,
              // user memories keep the project they came from (frontend shows it); visibility is by scope
              projectId: target.projectId,
              scope,
              kind,
              text,
              searchText: text.toLowerCase(),
              sourceConversationId: source.conversationId,
              sourceMessageId: source.messageId,
            },
          });
      await this.outbox.enqueue('memory', row.id);
      stored.push(row.id);
    }
    return stored;
  }

  /** Daily: memories unused for 180 days, conversations idle for 90 days. Disabled when DEMO_TODAY is set. */
  async retention() {
    if (config.demoToday) return { skipped: true };
    const memCutoff = new Date(Date.now() - 180 * 86400_000);
    const convCutoff = new Date(Date.now() - 90 * 86400_000);
    const old = await this.prisma.agentMemory.findMany({
      where: { OR: [{ lastUsedAt: { lt: memCutoff } }, { lastUsedAt: null, createdAt: { lt: memCutoff } }] },
      select: { id: true },
    });
    await this.prisma.agentMemory.deleteMany({ where: { id: { in: old.map((m) => m.id) } } });
    for (const m of old) await this.outbox.enqueue('memory', m.id, 'delete');
    const convs = await this.prisma.agentConversation.deleteMany({ where: { lastMessageAt: { lt: convCutoff } } });
    this.log.log(`retention: ${old.length} memories, ${convs.count} conversations removed`);
    return { memories: old.length, conversations: convs.count };
  }
}

/** never remember passwords, API keys, card numbers… (settings screen promise) */
function looksSensitive(text: string) {
  return /(password|비밀번호|passwd|api[ _-]?key|secret|token|sk-[a-z0-9]{8,}|\b\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b|\b\d{6}-\d{7}\b)/i.test(text);
}
