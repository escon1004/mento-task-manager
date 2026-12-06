import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { today } from '../common/dates';
import { Errors } from '../common/errors';
import { effectiveEnd } from '../domain/calc';
import { taskInclude, toChecklistItem, toTask, type TaskDto, type TaskRow } from '../domain/serializers';
import { PrismaService } from './prisma.service';

export const MAX_TASKS = 1000;

export interface TaskFilters {
  status?: string[];
  memberId?: string;
  assigneeId?: string;
  label?: string;
  from?: string;
  to?: string;
  q?: string;
  delayed?: boolean;
  dueFrom?: string;
  dueTo?: string;
  sort?: 'board' | 'due' | 'delay' | 'priority' | 'updated' | 'progress' | 'boardOrder' | 'endDate' | 'delayDays' | 'updatedAt';
  limit?: number;
  cursor?: string;
  include?: string;
}

@Injectable()
export class TaskQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async rows(where: Prisma.TaskWhereInput): Promise<TaskRow[]> {
    return this.prisma.task.findMany({ where, include: taskInclude, orderBy: [{ boardOrder: 'asc' }, { createdAt: 'asc' }], take: MAX_TASKS });
  }

  async one(taskId: string): Promise<TaskRow> {
    const t = await this.prisma.task.findUnique({ where: { id: taskId }, include: taskInclude });
    if (!t) throw Errors.notFound('Task');
    return t;
  }

  async dto(taskId: string): Promise<TaskDto> {
    return toTask(await this.one(taskId), today());
  }

  async all(projectId: string): Promise<TaskDto[]> {
    const day = today();
    return (await this.rows({ projectId })).map((t) => toTask(t, day));
  }

  /** GET /projects/{id}/tasks (spec §6.1 + MCP extras). No limit → everything (≤ 1000). */
  async list(projectId: string, f: TaskFilters): Promise<{ items: TaskDto[]; total: number; nextCursor: string | null }> {
    const where: Prisma.TaskWhereInput = { projectId };
    if (f.status?.length) where.status = { in: f.status };
    if (f.label) where.label = f.label;
    if (f.assigneeId) where.assigneeId = f.assigneeId;
    if (f.memberId) where.OR = [{ assigneeId: f.memberId }, { participants: { some: { userId: f.memberId } } }];
    if (f.q) where.searchText = { contains: f.q.toLowerCase() };
    if (f.dueFrom || f.dueTo) where.endDate = { ...(f.dueFrom ? { gte: f.dueFrom } : {}), ...(f.dueTo ? { lte: f.dueTo } : {}) };
    if (f.to) where.startDate = { lte: f.to };

    const day = today();
    let items = (await this.rows(where)).map((t) => toTask(t, day));
    if (f.from) items = items.filter((t) => effectiveEnd(t) >= f.from!);
    if (f.delayed !== undefined) items = items.filter((t) => t.isDelayed === f.delayed);

    const PRIO: Record<string, number> = { high: 0, medium: 1, low: 2 };
    const due = (t: TaskDto) => effectiveEnd(t);
    const cmp: Record<string, (a: TaskDto, b: TaskDto) => number> = {
      board: (a, b) => a.boardOrder - b.boardOrder,
      due: (a, b) => due(a).localeCompare(due(b)) || PRIO[a.priority] - PRIO[b.priority],
      delay: (a, b) => b.delayDays - a.delayDays || due(a).localeCompare(due(b)),
      priority: (a, b) => PRIO[a.priority] - PRIO[b.priority] || due(a).localeCompare(due(b)),
      updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
      progress: (a, b) => a.progress - b.progress || due(a).localeCompare(due(b)),
      // legacy names
      boardOrder: (a, b) => a.boardOrder - b.boardOrder,
      endDate: (a, b) => a.endDate.localeCompare(b.endDate) || a.boardOrder - b.boardOrder,
      delayDays: (a, b) => b.delayDays - a.delayDays || a.endDate.localeCompare(b.endDate),
      updatedAt: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
    };
    items.sort(cmp[f.sort ?? 'board']);

    const total = items.length;
    let page = items;
    let next: string | null = null;
    if (f.limit) {
      // opaque offset cursor; stable enough for read-only MCP paging
      const offset = f.cursor ? Number(Buffer.from(f.cursor, 'base64url').toString()) || 0 : 0;
      page = items.slice(offset, offset + f.limit);
      next = offset + f.limit < total ? Buffer.from(String(offset + f.limit)).toString('base64url') : null;
    }
    if (f.include?.split(',').map((x) => x.trim()).includes('checklist')) {
      const all = await this.prisma.checklistItem.findMany({ where: { taskId: { in: page.map((t) => t.id) } }, orderBy: [{ taskId: 'asc' }, { order: 'asc' }] });
      const byTask = new Map<string, ReturnType<typeof toChecklistItem>[]>();
      for (const c of all) byTask.set(c.taskId, [...(byTask.get(c.taskId) ?? []), toChecklistItem(c)]);
      page = page.map((t) => ({ ...t, checklist: byTask.get(t.id) ?? [] }));
    }
    return { items: page, total, nextCursor: next };
  }
}
