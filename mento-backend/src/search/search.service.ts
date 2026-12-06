import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { SearchConfig } from '@prisma/client';
import { QdrantClient } from '@qdrant/js-client-rest';
import { createHash } from 'node:crypto';
import { config } from '../config';
import { today, ts } from '../common/dates';
import { decrypt, embedTexts, LlmService } from '../services/llm.service';
import { PrismaService } from '../services/prisma.service';
import { toTask, taskInclude, type TaskDto } from '../domain/serializers';
import { documentVector, makeSnippet, queryVector, tokenize, type Bm25Params, type SparseVector, type Tokenizer } from './bm25';

export type SearchMode = 'hybrid' | 'semantic' | 'keyword';
export type SearchField = 'title' | 'description' | 'checklist' | 'comment';

export interface TaskSearchItem {
  task: TaskDto;
  score: number;
  sources: ('dense' | 'sparse')[];
  matches: { field: SearchField; snippet: string; highlights: [number, number][]; activityId?: string }[];
}

interface Doc {
  pointId: string;
  kind: 'task' | 'comment' | 'memory';
  refId: string;
  taskId: string | null;
  workspaceId: string;
  text: string;
  payload: Record<string, unknown>;
}

interface Embedding {
  baseUrl: string;
  apiKey: string | null;
  model: string;
  dimension: number | null;
}

const BM25: Bm25Params = { k1: 1.2, b: 0.75, avgLen: Number(process.env.SEARCH_BM25_AVG_LEN) || 40 };
const RRF_GROUP_SIZE = 3;

/** Deterministic UUID (v5-style, sha1) from (kind, id): Qdrant point ids must be UUIDs or integers. */
export function pointIdOf(kind: string, id: string): string {
  const h = createHash('sha1').update(`mento:${kind}:${id}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Qdrant hybrid search (architecture doc "Qdrant 하이브리드 검색"). The backend owns indexing and search;
 * MCP only calls GET /projects/{id}/tasks/search. Without Qdrant everything falls back to SQLite search_text.
 */
@Injectable()
export class SearchService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Search');
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private reindexing = new Set<string>();
  private downSince: number | null = null;
  private readonly embedCache = new Map<string, { v: number[]; exp: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
  ) {}

  // ================================================================ config
  async config(workspaceId: string): Promise<SearchConfig> {
    return (
      (await this.prisma.searchConfig.findUnique({ where: { workspaceId } })) ??
      (await this.prisma.searchConfig.create({ data: { workspaceId } }))
    );
  }

  qdrantUrl(cfg: SearchConfig) {
    return (cfg.qdrantUrl || process.env.QDRANT_URL || 'http://localhost:6333').replace(/\/+$/, '');
  }

  aliases(cfg: SearchConfig) {
    const tasks = cfg.collection || 'mento_tasks';
    const base = tasks.replace(/_tasks$/, '');
    return { tasks, memories: `${base}_memories` };
  }

  client(cfg: SearchConfig, override?: { url?: string; apiKey?: string | null }) {
    const apiKey = override?.apiKey !== undefined ? override.apiKey : decrypt(cfg.qdrantApiKeyEnc);
    return new QdrantClient({ url: override?.url ?? this.qdrantUrl(cfg), apiKey: apiKey ?? undefined, checkCompatibility: false, timeout: 10_000 });
  }

  async embedding(workspaceId: string): Promise<Embedding | null> {
    const r = this.llm.resolve(await this.llm.get(workspaceId));
    if (!r.embedding.baseUrl || !r.embedding.model) return null;
    return { baseUrl: r.embedding.baseUrl, apiKey: r.embedding.apiKey, model: r.embedding.model, dimension: r.embedding.dimension };
  }

  private tokenizer(cfg: SearchConfig): Tokenizer {
    return cfg.tokenizer === 'whitespace' ? 'whitespace' : 'ko_bigram';
  }

  private async embed(emb: Embedding, texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 32) out.push(...(await embedTexts(emb.baseUrl, emb.apiKey, emb.model, texts.slice(i, i + 32))));
    return out;
  }

  /** query embeddings cached for 5 minutes */
  private async embedQuery(emb: Embedding, q: string): Promise<number[]> {
    const key = `${emb.baseUrl}|${emb.model}|${q}`;
    const hit = this.embedCache.get(key);
    if (hit && hit.exp > Date.now()) return hit.v;
    const [v] = await this.embed(emb, [q]);
    this.embedCache.set(key, { v, exp: Date.now() + 5 * 60_000 });
    if (this.embedCache.size > 500) this.embedCache.delete(this.embedCache.keys().next().value!);
    return v;
  }

  // ================================================================ documents
  private async taskDocs(where: { id?: { in: string[] }; project?: { workspaceId: string } }, cfg?: SearchConfig): Promise<Doc[]> {
    const rows = await this.prisma.task.findMany({
      where,
      include: { checklist: { orderBy: { order: 'asc' } }, project: { select: { workspaceId: true } } },
    });
    const names = new Map((await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((t) => t.assigneeId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const docs: Doc[] = [];
    for (const t of rows) {
      const c = cfg ?? (await this.config(t.project.workspaceId));
      const checklist = c.sourceChecklist ? t.checklist.map((i) => i.text) : [];
      const description = c.sourceTask ? t.description : '';
      const assigneeName = names.get(t.assigneeId) ?? '';
      // title ×2 + description + checklist + label + assignee name
      const text = [t.title, t.title, description, ...checklist, t.label, assigneeName].filter(Boolean).join('\n');
      docs.push({
        pointId: pointIdOf('task', t.id),
        kind: 'task',
        refId: t.id,
        taskId: t.id,
        workspaceId: t.project.workspaceId,
        text,
        payload: {
          workspaceId: t.project.workspaceId,
          projectId: t.projectId,
          taskId: t.id,
          kind: 'task',
          status: t.status,
          assigneeId: t.assigneeId,
          label: t.label,
          endDate: t.endDate,
          title: t.title,
          description,
          checklist,
          assigneeName,
        },
      });
    }
    return docs;
  }

  private async commentDocs(where: { id?: { in: string[] }; project?: { workspaceId: string } }): Promise<Doc[]> {
    const rows = await this.prisma.activity.findMany({ where: { ...where, type: 'comment', taskId: { not: null } }, include: { project: { select: { workspaceId: true } } } });
    const tasks = new Map(
      (await this.prisma.task.findMany({ where: { id: { in: rows.map((r) => r.taskId!) } }, select: { id: true, status: true, assigneeId: true, label: true, endDate: true } })).map((t) => [t.id, t]),
    );
    const docs: Doc[] = [];
    for (const a of rows) {
      const t = tasks.get(a.taskId!);
      if (!t) continue;
      const body = a.commentBody ?? '';
      docs.push({
        pointId: pointIdOf('comment', a.id),
        kind: 'comment',
        refId: a.id,
        taskId: t.id,
        workspaceId: a.project.workspaceId,
        text: body,
        payload: { workspaceId: a.project.workspaceId, projectId: a.projectId, taskId: t.id, activityId: a.id, kind: 'comment', status: t.status, assigneeId: t.assigneeId, label: t.label, endDate: t.endDate, body },
      });
    }
    return docs;
  }

  private async memoryDocs(where: { id?: { in: string[] }; workspaceId?: string }): Promise<Doc[]> {
    const rows = await this.prisma.agentMemory.findMany({ where });
    return rows.map((m) => ({
      pointId: pointIdOf('memory', m.id),
      kind: 'memory' as const,
      refId: m.id,
      taskId: null,
      workspaceId: m.workspaceId,
      text: m.text,
      payload: { workspaceId: m.workspaceId, userId: m.userId, projectId: m.projectId ?? '', scope: m.scope, kind: m.kind, memoryId: m.id, text: m.text },
    }));
  }

  // ================================================================ collections
  private async createCollection(client: QdrantClient, name: string, dim: number | null, kind: 'tasks' | 'memories') {
    await client.createCollection(name, {
      vectors: dim ? { dense: { size: dim, distance: 'Cosine' } } : {},
      sparse_vectors: { sparse: { modifier: 'idf' } },
    } as never);
    const fields = kind === 'tasks' ? ['workspaceId', 'projectId', 'taskId', 'kind', 'status', 'assigneeId', 'label', 'endDate'] : ['workspaceId', 'userId', 'projectId', 'scope', 'kind'];
    for (const f of fields) await client.createPayloadIndex(name, { field_name: f, field_schema: 'keyword', wait: true });
  }

  private async aliasTarget(client: QdrantClient, alias: string): Promise<string | null> {
    const { aliases } = await client.getAliases();
    return aliases.find((a) => a.alias_name === alias)?.collection_name ?? null;
  }

  private async pointsFor(docs: Doc[], cfg: SearchConfig, emb: Embedding | null, withDense: boolean) {
    const tk = this.tokenizer(cfg);
    const dense = withDense && emb ? await this.embed(emb, docs.map((d) => d.text)) : null;
    return docs.map((d, i) => ({
      id: d.pointId,
      vector: { sparse: documentVector(d.text, tk, BM25), ...(dense ? { dense: dense[i] } : {}) } as Record<string, unknown>,
      payload: { ...d.payload, textHash: this.hashOf(d, cfg) },
    }));
  }

  private hashOf(d: Doc, cfg: SearchConfig) {
    return sha256(`${cfg.tokenizer}|${d.text}`);
  }

  // ================================================================ incremental indexing (worker)
  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), 3_000);
    this.timer.unref();
    setTimeout(() => void this.bootstrap(), 1_000).unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Create collections/aliases on first start (full index), or rebuild when the dense setup no longer matches. */
  private async bootstrap() {
    for (const ws of await this.prisma.workspace.findMany({ select: { id: true } })) {
      try {
        const cfg = await this.config(ws.id);
        const client = this.client(cfg);
        const target = await this.aliasTarget(client, this.aliases(cfg).tasks);
        if (!target) await this.autoReindex(ws.id, 'bootstrap');
        this.downSince = null;
      } catch (e) {
        this.markDown(e);
      }
    }
  }

  private markDown(e: unknown) {
    if (!this.downSince) this.log.warn(`Qdrant unavailable (${(e as Error).message}); search falls back to SQLite until it is back`);
    this.downSince ??= Date.now();
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const rows = await this.prisma.searchOutbox.findMany({ where: { processedAt: null }, orderBy: { id: 'asc' }, take: 100 });
      if (rows.length) await this.process(rows);
      await this.backfillDense();
    } catch (e) {
      this.markDown(e);
    } finally {
      this.busy = false;
    }
  }

  private async process(rows: { id: number; kind: string; refId: string; op: string; taskId: string | null }[]) {
    // latest op per (kind, refId) wins
    const latest = new Map<string, (typeof rows)[number]>();
    for (const r of rows) latest.set(`${r.kind}:${r.refId}`, r);
    const byKind = (kind: string, op: string) => [...latest.values()].filter((r) => r.kind === kind && r.op === op).map((r) => r.refId);

    const docs = [
      ...(await this.taskDocs({ id: { in: byKind('task', 'upsert') } })),
      ...(await this.commentDocs({ id: { in: byKind('comment', 'upsert') } })),
      ...(await this.memoryDocs({ id: { in: byKind('memory', 'upsert') } })),
    ];
    // upserts whose source row is gone are deletes
    const found = new Set(docs.map((d) => `${d.kind}:${d.refId}`));
    const deletes = [...latest.values()].filter((r) => r.op === 'delete' || !found.has(`${r.kind}:${r.refId}`));

    const workspaces = new Set(docs.map((d) => d.workspaceId));
    if (!workspaces.size && deletes.length) for (const w of await this.prisma.workspace.findMany({ select: { id: true } })) workspaces.add(w.id);
    for (const wsId of workspaces) {
      if (this.reindexing.has(wsId)) return; // a rebuild is running: keep the rows for after the alias swap
      const cfg = await this.config(wsId);
      const client = this.client(cfg);
      const { tasks: taskAlias, memories: memAlias } = this.aliases(cfg);
      if (!(await this.aliasTarget(client, taskAlias))) {
        await this.autoReindex(wsId, 'bootstrap');
        return;
      }
      const emb = await this.embedding(wsId);
      const denseOk = !!emb && !!cfg.denseDimension;
      const mine = docs.filter((d) => d.workspaceId === wsId);
      const states = new Map((await this.prisma.searchIndexState.findMany({ where: { pointId: { in: mine.map((d) => d.pointId) } } })).map((s) => [s.pointId, s]));

      const unchanged = mine.filter((d) => {
        const s = states.get(d.pointId);
        return s && s.textHash === this.hashOf(d, cfg) && (s.hasDense || !denseOk);
      });
      const changed = mine.filter((d) => !unchanged.includes(d));

      for (const d of unchanged) {
        const coll = d.kind === 'memory' ? memAlias : taskAlias;
        await client.setPayload(coll, { payload: d.payload, points: [d.pointId], wait: true });
      }
      // task payload changes (status/assignee/...) also apply to its comment points
      for (const d of mine.filter((x) => x.kind === 'task')) {
        const p = d.payload;
        await client.setPayload(taskAlias, {
          payload: { status: p.status, assigneeId: p.assigneeId, label: p.label, endDate: p.endDate },
          filter: { must: [{ key: 'taskId', match: { value: d.refId } }, { key: 'kind', match: { value: 'comment' } }] },
          wait: true,
        });
      }
      for (const coll of [taskAlias, memAlias]) {
        const batch = changed.filter((d) => (coll === memAlias) === (d.kind === 'memory'));
        if (!batch.length) continue;
        let points;
        try {
          points = await this.pointsFor(batch, cfg, emb, denseOk);
        } catch (e) {
          this.log.warn(`embedding failed (${(e as Error).message}); indexing sparse only`);
          points = await this.pointsFor(batch, cfg, null, false);
        }
        await client.upsert(coll, { wait: true, points: points as never });
        for (const [i, d] of batch.entries()) {
          const hasDense = 'dense' in points[i].vector;
          await this.prisma.searchIndexState.upsert({
            where: { pointId: d.pointId },
            create: { pointId: d.pointId, kind: d.kind, refId: d.refId, taskId: d.taskId, textHash: this.hashOf(d, cfg), hasDense },
            update: { textHash: this.hashOf(d, cfg), hasDense },
          });
        }
      }
      for (const r of deletes) {
        const coll = r.kind === 'memory' ? memAlias : taskAlias;
        await client.delete(coll, { points: [pointIdOf(r.kind, r.refId)], wait: true });
        await this.prisma.searchIndexState.deleteMany({ where: { pointId: pointIdOf(r.kind, r.refId) } });
        if (r.kind === 'task') {
          // a deleted task takes its comment points with it
          await client.delete(taskAlias, { filter: { must: [{ key: 'taskId', match: { value: r.refId } }] }, wait: true });
          await this.prisma.searchIndexState.deleteMany({ where: { taskId: r.refId } });
        }
      }
      await this.prisma.searchConfig.update({ where: { workspaceId: wsId }, data: { lastIndexedAt: new Date(), lastError: null } });
    }
    await this.prisma.searchOutbox.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { processedAt: new Date() } });
    this.downSince = null;
  }

  /**
   * Points indexed while no embedding model was set carry only a BM25 vector. Once embeddings are configured:
   * collection without a dense vector (or another dimension) → full rebuild; otherwise re-upsert in batches.
   */
  private async backfillDense() {
    for (const ws of await this.prisma.workspace.findMany({ select: { id: true } })) {
      if (this.reindexing.has(ws.id)) continue;
      const emb = await this.embedding(ws.id);
      if (!emb) continue;
      const cfg = await this.config(ws.id);
      if (!cfg.denseDimension || cfg.denseModel !== emb.model || (emb.dimension && emb.dimension !== cfg.denseDimension)) {
        if (cfg.tasksVersion > 0) await this.autoReindex(ws.id, 'llm');
        continue;
      }
      const sparse = await this.prisma.searchIndexState.findMany({ where: { hasDense: false }, take: 64 });
      for (const s of sparse) await this.prisma.searchOutbox.create({ data: { kind: s.kind, refId: s.refId, op: 'upsert', taskId: s.taskId } });
    }
  }

  // ================================================================ full reindex (blue/green via alias)
  async startReindex(workspaceId: string, reason: string): Promise<string> {
    if (this.reindexing.has(workspaceId)) {
      const running = await this.prisma.reindexJob.findFirst({ where: { status: { in: ['queued', 'running'] } }, orderBy: { createdAt: 'desc' } });
      if (running) return running.id;
    }
    const job = await this.prisma.reindexJob.create({ data: { reason } });
    void this.runReindex(workspaceId, job.id);
    return job.id;
  }

  private lastAuto = new Map<string, number>();
  /** automatic rebuilds (bootstrap / embedding change) at most every 5 minutes, so an unreachable Qdrant doesn't spawn jobs */
  private async autoReindex(workspaceId: string, reason: string) {
    if (Date.now() - (this.lastAuto.get(workspaceId) ?? 0) < 5 * 60_000) return;
    this.lastAuto.set(workspaceId, Date.now());
    await this.startReindex(workspaceId, reason);
  }

  private async runReindex(workspaceId: string, jobId: string) {
    if (this.reindexing.has(workspaceId)) return;
    this.reindexing.add(workspaceId);
    const started = new Date();
    try {
      await this.prisma.reindexJob.update({ where: { id: jobId }, data: { status: 'running', startedAt: started } });
      const cfg = await this.config(workspaceId);
      const client = this.client(cfg);
      const { tasks: taskAlias, memories: memAlias } = this.aliases(cfg);
      let emb = await this.embedding(workspaceId);
      let dim: number | null = null;
      if (emb) {
        try {
          dim = (await this.embed(emb, ['dimension probe']))[0].length;
        } catch (e) {
          this.log.warn(`embedding unavailable during reindex (${(e as Error).message}); building sparse-only collections`);
          emb = null;
        }
      }
      const tv = cfg.tasksVersion + 1;
      const mv = cfg.memoriesVersion + 1;
      const newTasks = `${taskAlias}_v${tv}`;
      const newMem = `${memAlias}_v${mv}`;
      for (const n of [newTasks, newMem]) if ((await client.collectionExists(n)).exists) await client.deleteCollection(n);
      await this.createCollection(client, newTasks, dim, 'tasks');
      await this.createCollection(client, newMem, dim, 'memories');

      const freshCfg = { ...cfg };
      const taskDocs = await this.taskDocs({ project: { workspaceId } }, freshCfg);
      const commentDocs = cfg.sourceComment ? await this.commentDocs({ project: { workspaceId } }) : [];
      const memDocs = await this.memoryDocs({ workspaceId });
      const all = [...taskDocs, ...commentDocs, ...memDocs];
      await this.prisma.reindexJob.update({ where: { id: jobId }, data: { total: all.length } });

      const states: { pointId: string; kind: string; refId: string; taskId: string | null; textHash: string; hasDense: boolean }[] = [];
      let processed = 0;
      for (const [coll, docs] of [
        [newTasks, [...taskDocs, ...commentDocs]],
        [newMem, memDocs],
      ] as const) {
        for (let i = 0; i < docs.length; i += 64) {
          const batch = docs.slice(i, i + 64);
          const points = await this.pointsFor(batch, cfg, emb, !!dim);
          await client.upsert(coll, { wait: true, points: points as never });
          batch.forEach((d) => states.push({ pointId: d.pointId, kind: d.kind, refId: d.refId, taskId: d.taskId, textHash: this.hashOf(d, cfg), hasDense: !!dim }));
          processed += batch.length;
          await this.prisma.reindexJob.update({ where: { id: jobId }, data: { processed } });
        }
      }

      // swap aliases atomically, then drop the old collections
      const oldTasks = await this.aliasTarget(client, taskAlias);
      const oldMem = await this.aliasTarget(client, memAlias);
      const actions: unknown[] = [];
      if (oldTasks) actions.push({ delete_alias: { alias_name: taskAlias } });
      if (oldMem) actions.push({ delete_alias: { alias_name: memAlias } });
      actions.push({ create_alias: { collection_name: newTasks, alias_name: taskAlias } }, { create_alias: { collection_name: newMem, alias_name: memAlias } });
      await client.updateCollectionAliases({ actions } as never);
      for (const old of [oldTasks, oldMem]) if (old && old !== newTasks && old !== newMem) await client.deleteCollection(old).catch(() => undefined);

      await this.prisma.$transaction([
        this.prisma.searchIndexState.deleteMany({}),
        ...states.map((s) => this.prisma.searchIndexState.create({ data: s })),
        this.prisma.searchConfig.update({
          where: { workspaceId },
          data: { tasksVersion: tv, memoriesVersion: mv, denseDimension: dim, denseModel: dim ? (emb?.model ?? null) : null, lastIndexedAt: new Date(), lastError: null },
        }),
        // everything changed before the rebuild started is already in the new collections
        this.prisma.searchOutbox.updateMany({ where: { processedAt: null, createdAt: { lt: started } }, data: { processedAt: new Date() } }),
        this.prisma.reindexJob.update({ where: { id: jobId }, data: { status: 'done', finishedAt: new Date() } }),
      ]);
      this.downSince = null;
      this.log.log(`reindex done: ${newTasks} (${taskDocs.length + commentDocs.length}) + ${newMem} (${memDocs.length}), dense=${dim ?? 'none'}`);
    } catch (e) {
      const msg = (e as Error).message;
      this.markDown(e);
      await this.prisma.reindexJob.update({ where: { id: jobId }, data: { status: 'failed', error: msg, finishedAt: new Date() } }).catch(() => undefined);
      await this.prisma.searchConfig.update({ where: { workspaceId }, data: { lastError: msg } }).catch(() => undefined);
    } finally {
      this.reindexing.delete(workspaceId);
    }
  }

  isReindexing(workspaceId: string) {
    return this.reindexing.has(workspaceId);
  }

  // ================================================================ status (settings screen)
  async indexStatus(workspaceId: string) {
    const cfg = await this.config(workspaceId);
    const { tasks: alias } = this.aliases(cfg);
    const [task, comment, sparseOnly, pending, job] = await Promise.all([
      this.prisma.searchIndexState.count({ where: { kind: 'task' } }),
      this.prisma.searchIndexState.count({ where: { kind: 'comment' } }),
      this.prisma.searchIndexState.count({ where: { hasDense: false } }),
      this.prisma.searchOutbox.count({ where: { processedAt: null } }),
      this.prisma.reindexJob.findFirst({ where: { status: { in: ['queued', 'running'] } }, orderBy: { createdAt: 'desc' } }),
    ]);
    const memories = await this.prisma.searchIndexState.count({ where: { kind: 'memory' } });
    const status: 'ready' | 'indexing' | 'error' = this.reindexing.has(workspaceId) || job ? 'indexing' : this.downSince || cfg.lastError ? 'error' : 'ready';
    return {
      status,
      pending,
      counts: { task, comment, memory: memories, total: task + comment + memories, sparseOnly },
      collection: cfg.tasksVersion ? `${alias}_v${cfg.tasksVersion}` : null,
      alias,
      lastIndexedAt: ts(cfg.lastIndexedAt),
      job: job ? { id: job.id, processed: job.processed, total: job.total } : null,
      error: this.downSince ? 'Qdrant에 연결할 수 없어요' : cfg.lastError,
    };
  }

  // ================================================================ task search
  /**
   * Hybrid = Qdrant Query API: prefetch dense + sparse, RRF fusion, grouped by taskId (task + comment points).
   * Always filtered by projectId (caller membership is checked by the controller). Tasks are re-read from the DB.
   */
  async searchTasks(
    workspaceId: string,
    projectId: string,
    q: string,
    opts: { mode: SearchMode | 'auto'; status?: string; assigneeId?: string; limit: number; source?: 'tasks' | 'comments' | 'all' },
  ): Promise<{ mode: SearchMode; tookMs: number; items: TaskSearchItem[]; fallback: boolean }> {
    const started = Date.now();
    const cfg = await this.config(workspaceId);
    const emb = await this.embedding(workspaceId);
    const denseReady = !!emb && !!cfg.denseDimension;
    let mode: SearchMode = opts.mode === 'auto' ? (cfg.defaultMode as SearchMode) : opts.mode;
    if (mode !== 'keyword' && !denseReady) mode = 'keyword';
    const tk = this.tokenizer(cfg);

    try {
      if (!cfg.tasksVersion) throw new Error('index not built yet');
      const client = this.client(cfg);
      const alias = this.aliases(cfg).tasks;
      const must: unknown[] = [{ key: 'workspaceId', match: { value: workspaceId } }, { key: 'projectId', match: { value: projectId } }];
      if (opts.status) must.push({ key: 'status', match: { value: opts.status } });
      if (opts.assigneeId) must.push({ key: 'assigneeId', match: { value: opts.assigneeId } });
      if (opts.source === 'tasks') must.push({ key: 'kind', match: { value: 'task' } });
      if (opts.source === 'comments') must.push({ key: 'kind', match: { value: 'comment' } });
      const filter = { must };
      const sparse: SparseVector = queryVector(q, tk);
      const dense = mode !== 'keyword' && emb ? await this.embedQuery(emb, q) : null;
      const cand = Math.max(opts.limit, cfg.candidates);

      const base = { filter, limit: opts.limit, group_by: 'taskId', group_size: RRF_GROUP_SIZE, with_payload: true };
      const body =
        mode === 'hybrid'
          ? { ...base, prefetch: [{ query: dense, using: 'dense', limit: cand, filter }, { query: sparse, using: 'sparse', limit: cand, filter }], query: { fusion: 'rrf' } }
          : mode === 'semantic'
            ? { ...base, query: dense, using: 'dense' }
            : { ...base, query: sparse, using: 'sparse' };
      if (mode === 'keyword' && !sparse.indices.length) return { mode, tookMs: Date.now() - started, items: [], fallback: false };
      const res = (await client.queryGroups(alias, body as never)) as unknown as { groups: { id: string; hits: { score: number; payload: Record<string, unknown> }[] }[] };

      // which retriever found each task (for `sources`)
      const denseIds = new Set<string>();
      const sparseIds = new Set<string>();
      if (mode === 'hybrid') {
        const [d, s] = (await client.queryBatch(alias, {
          searches: [
            { query: dense, using: 'dense', limit: cand, filter, with_payload: ['taskId'] },
            { query: sparse, using: 'sparse', limit: cand, filter, with_payload: ['taskId'] },
          ],
        } as never)) as unknown as { points: { payload: { taskId: string } }[] }[];
        d.points.forEach((p) => denseIds.add(p.payload.taskId));
        s.points.forEach((p) => sparseIds.add(p.payload.taskId));
      }

      const taskIds = res.groups.map((g) => String(g.id));
      const rows = await this.prisma.task.findMany({ where: { id: { in: taskIds }, projectId }, include: taskInclude });
      const byId = new Map(rows.map((r) => [r.id, r]));
      const day = today();
      const items: TaskSearchItem[] = [];
      for (const g of res.groups) {
        const row = byId.get(String(g.id));
        if (!row) continue; // deleted since indexing
        const sources: ('dense' | 'sparse')[] =
          mode === 'hybrid' ? [...(denseIds.has(row.id) ? ['dense' as const] : []), ...(sparseIds.has(row.id) ? ['sparse' as const] : [])] : mode === 'semantic' ? ['dense'] : ['sparse'];
        items.push({ task: toTask(row, day), score: Number((g.hits[0]?.score ?? 0).toFixed(4)), sources, matches: this.matchesFromHits(g.hits.map((h) => h.payload), q, tk) });
      }
      this.downSince = null;
      return { mode, tookMs: Date.now() - started, items, fallback: false };
    } catch (e) {
      if (!(e instanceof Error && e.message === 'index not built yet')) this.markDown(e);
      const items = await this.sqlSearch(projectId, q, tk, opts);
      return { mode: 'keyword', tookMs: Date.now() - started, items, fallback: true };
    }
  }

  private matchesFromHits(hits: Record<string, unknown>[], q: string, tk: Tokenizer) {
    const out: TaskSearchItem['matches'] = [];
    const add = (field: SearchField, text: string, activityId?: string) => {
      if (!text) return;
      const s = makeSnippet(text, q, tk);
      if (s.matched) out.push({ field, snippet: s.snippet, highlights: s.highlights, ...(activityId ? { activityId } : {}) });
    };
    for (const p of hits) {
      if (p.kind === 'comment') add('comment', String(p.body ?? ''), String(p.activityId));
      else {
        add('title', String(p.title ?? ''));
        add('description', String(p.description ?? ''));
        for (const c of (p.checklist as string[]) ?? []) add('checklist', c);
      }
    }
    if (!out.length) {
      // pure semantic hit: show the best chunk without highlights
      const p = hits[0] ?? {};
      const text = p.kind === 'comment' ? String(p.body ?? '') : String(p.description || p.title || '');
      if (text) out.push({ field: p.kind === 'comment' ? 'comment' : p.description ? 'description' : 'title', snippet: text.length > 60 ? text.slice(0, 60) + '…' : text, highlights: [], ...(p.kind === 'comment' ? { activityId: String(p.activityId) } : {}) });
    }
    return out.slice(0, 4);
  }

  /** Fallback without Qdrant: token match over title/description/checklist/comments in SQLite. */
  private async sqlSearch(projectId: string, q: string, tk: Tokenizer, opts: { status?: string; assigneeId?: string; limit: number; source?: 'tasks' | 'comments' | 'all' }): Promise<TaskSearchItem[]> {
    const tokens = [...new Set(tokenize(q, tk))];
    if (!tokens.length) return [];
    const rows = await this.prisma.task.findMany({
      where: { projectId, ...(opts.status ? { status: opts.status } : {}), ...(opts.assigneeId ? { assigneeId: opts.assigneeId } : {}) },
      include: { ...taskInclude, checklist: true },
    });
    const comments = await this.prisma.activity.findMany({ where: { projectId, type: 'comment' }, select: { id: true, taskId: true, commentBody: true } });
    const day = today();
    const scored = rows
      .map((t) => {
        const fields: [SearchField, string, string?][] = [
          ...(opts.source === 'comments' ? [] : ([['title', t.title], ['description', t.description], ...t.checklist.map((c) => ['checklist', c.text])] as [SearchField, string][])),
          ...(opts.source === 'tasks' ? [] : comments.filter((c) => c.taskId === t.id).map((c) => ['comment', c.commentBody ?? '', c.id] as [SearchField, string, string])),
        ];
        // coverage first (distinct query tokens found anywhere in the task), then the best field per kind, so a task whose
        // checklist repeats one word doesn't outrank a task that matches the whole query
        const W: Record<SearchField, number> = { title: 3, description: 2, comment: 2, checklist: 1 };
        const covered = new Set<string>();
        const bestPerField = new Map<SearchField, number>();
        const matches: TaskSearchItem['matches'] = [];
        for (const [field, text, activityId] of fields) {
          const lower = text.toLowerCase();
          const hitToks = tokens.filter((tok) => lower.includes(tok));
          if (!hitToks.length) continue;
          hitToks.forEach((tok) => covered.add(tok));
          bestPerField.set(field, Math.max(bestPerField.get(field) ?? 0, (hitToks.length / tokens.length) * W[field]));
          const s = makeSnippet(text, q, tk);
          matches.push({ field, snippet: s.snippet, highlights: s.highlights, ...(activityId ? { activityId } : {}) });
        }
        const score = covered.size ? (covered.size / tokens.length) * 10 + [...bestPerField.values()].reduce((a, b) => a + b, 0) : 0;
        // strongest evidence first: full-coverage fields, then by field weight
        matches.sort((a, b) => W[b.field] - W[a.field]);
        return { t, score, matches };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, opts.limit);
    const max = scored[0]?.score ?? 1;
    return scored.map((x) => ({ task: toTask(x.t, day), score: Number((x.score / max).toFixed(4)), sources: ['sparse'], matches: x.matches.slice(0, 4) }));
  }

  // ================================================================ memory search / similarity
  /** ids of matching memories visible to the user: (user scope AND mine) OR (project scope AND in my projects). */
  async searchMemoryIds(
    workspaceId: string,
    userId: string,
    projectIds: string[],
    q: string,
    opts: { scope?: 'user' | 'project'; limit: number },
  ): Promise<{ id: string; score: number }[]> {
    const cfg = await this.config(workspaceId);
    const tk = this.tokenizer(cfg);
    const should: unknown[] = [];
    if (opts.scope !== 'project') should.push({ must: [{ key: 'scope', match: { value: 'user' } }, { key: 'userId', match: { value: userId } }] });
    if (opts.scope !== 'user' && projectIds.length) should.push({ must: [{ key: 'scope', match: { value: 'project' } }, { key: 'projectId', match: { any: projectIds } }] });
    if (!should.length) return [];
    try {
      if (!cfg.memoriesVersion) throw new Error('index not built yet');
      const client = this.client(cfg);
      const alias = this.aliases(cfg).memories;
      const emb = await this.embedding(workspaceId);
      const filter = { must: [{ key: 'workspaceId', match: { value: workspaceId } }], should };
      const sparse = queryVector(q, tk);
      const dense = emb && cfg.denseDimension ? await this.embedQuery(emb, q) : null;
      const body = dense
        ? { prefetch: [{ query: dense, using: 'dense', limit: 50, filter }, { query: sparse, using: 'sparse', limit: 50, filter }], query: { fusion: 'rrf' }, filter, limit: opts.limit, with_payload: ['memoryId'] }
        : { query: sparse, using: 'sparse', filter, limit: opts.limit, with_payload: ['memoryId'] };
      const r = (await client.query(alias, body as never)) as unknown as { points: { score: number; payload: { memoryId: string } }[] };
      return r.points.map((p) => ({ id: p.payload.memoryId, score: p.score }));
    } catch (e) {
      if (!(e instanceof Error && e.message === 'index not built yet')) this.markDown(e);
      const tokens = [...new Set(tokenize(q, tk))];
      if (!tokens.length) return [];
      const rows = await this.prisma.agentMemory.findMany({
        where: {
          workspaceId,
          OR: [
            ...(opts.scope !== 'project' ? [{ scope: 'user', userId }] : []),
            ...(opts.scope !== 'user' && projectIds.length ? [{ scope: 'project', projectId: { in: projectIds } }] : []),
          ],
        },
      });
      return rows
        .map((m) => ({ id: m.id, score: tokens.filter((t) => m.searchText.includes(t)).length / tokens.length }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, opts.limit);
    }
  }

  /** Which retrieval the last memory search could use (after the call: a failed Qdrant call marks it down). */
  async memoryMode(workspaceId: string): Promise<'hybrid' | 'keyword'> {
    const cfg = await this.config(workspaceId);
    const emb = await this.embedding(workspaceId);
    return cfg.memoriesVersion && !this.downSince && emb && cfg.denseDimension ? 'hybrid' : 'keyword';
  }

  /** Existing memory in the same scope with dense cosine ≥ threshold (or identical text without embeddings). */
  async findSimilarMemory(workspaceId: string, m: { scope: string; userId: string; projectId: string | null; text: string }, threshold = 0.9): Promise<string | null> {
    const normalized = m.text.trim().toLowerCase();
    const same = await this.prisma.agentMemory.findFirst({
      where: { workspaceId, scope: m.scope, ...(m.scope === 'user' ? { userId: m.userId } : { projectId: m.projectId }), searchText: normalized },
    });
    if (same) return same.id;
    try {
      const cfg = await this.config(workspaceId);
      const emb = await this.embedding(workspaceId);
      if (!emb || !cfg.denseDimension || !cfg.memoriesVersion) return null;
      const client = this.client(cfg);
      const [vec] = await this.embed(emb, [m.text]);
      const must: unknown[] = [{ key: 'workspaceId', match: { value: workspaceId } }, { key: 'scope', match: { value: m.scope } }];
      must.push(m.scope === 'user' ? { key: 'userId', match: { value: m.userId } } : { key: 'projectId', match: { value: m.projectId ?? '' } });
      const r = (await client.query(this.aliases(cfg).memories, { query: vec, using: 'dense', filter: { must }, limit: 1, score_threshold: threshold, with_payload: ['memoryId'] } as never)) as unknown as {
        points: { payload: { memoryId: string } }[];
      };
      return r.points[0]?.payload.memoryId ?? null;
    } catch {
      return null;
    }
  }

  /** Connection test for the settings screen. */
  async test(url: string, apiKey: string | null) {
    const started = Date.now();
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('http(s) only');
      const res = await fetch(url.replace(/\/+$/, '') + '/', { headers: apiKey ? { 'api-key': apiKey } : {}, signal: AbortSignal.timeout(5_000), redirect: 'manual' });
      if (res.status === 401 || res.status === 403) return { ok: false, version: null, latencyMs: null, error: { code: 'UPSTREAM_401', message: 'API 키가 올바르지 않아요' } };
      const json = (await res.json().catch(() => null)) as { version?: string; title?: string } | null;
      if (!res.ok || !json?.version) return { ok: false, version: null, latencyMs: null, error: { code: 'INVALID_RESPONSE', message: 'Qdrant 응답이 아니에요' } };
      return { ok: true, version: json.version, latencyMs: Date.now() - started, error: null };
    } catch (e) {
      const name = (e as Error).name;
      return { ok: false, version: null, latencyMs: null, error: name === 'TimeoutError' ? { code: 'TIMEOUT', message: '5초 안에 응답이 없어요' } : { code: 'NETWORK', message: 'Qdrant에 연결할 수 없어요' } };
    }
  }

  /** env default shown when nothing is saved */
  defaults() {
    return { url: process.env.QDRANT_URL || 'http://localhost:6333', avgLen: BM25.avgLen, configTz: config.tz };
  }
}
