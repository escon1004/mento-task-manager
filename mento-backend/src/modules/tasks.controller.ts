import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../common/auth';
import { today, ts } from '../common/dates';
import { groupOfLabel, PRIORITIES, ROLE_RANK, STATUS_LABEL, TASK_GROUPS, TASK_LABELS, TASK_STATUSES, type TaskStatus } from '../common/enums';
import { AppError, Errors } from '../common/errors';
import { Doc, zBoolQuery, zCsv, zDate, zLimit, zp } from '../common/zod';
import { effectiveEnd } from '../domain/calc';
import { toActivity, toChecklistItem, toMilestone, toTask, toTaskDetail, toTaskProgress } from '../domain/serializers';
import { S } from '../domain/schemas';
import { AccessService, type ProjectCtx } from '../services/access.service';
import { ActivityService, actorLabel } from '../services/activity.service';
import { EventsService } from '../services/events.service';
import { NotificationsService } from '../services/notifications.service';
import { PrismaService } from '../services/prisma.service';
import { TaskQueryService } from '../services/task-query.service';
import { OutboxService } from '../search/outbox.service';

const GAP = 1024;

const ListQuery = z.object({
  status: zCsv(TASK_STATUSES).optional(),
  memberId: z.string().optional().describe('assignee OR participant'),
  assigneeId: z.string().optional().describe('assignee only'),
  label: z.enum(TASK_LABELS).optional(),
  from: zDate.optional().describe('period overlaps [from, to]: startDate <= to AND (expectedEndDate ?? endDate) >= from'),
  to: zDate.optional(),
  q: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => (v ? v : undefined))
    .describe('title/description search; empty = no filter'),
  delayed: zBoolQuery.optional(),
  dueFrom: zDate.optional().describe('endDate >= dueFrom'),
  dueTo: zDate.optional().describe('endDate <= dueTo'),
  sort: z
    .enum(['board', 'due', 'delay', 'priority', 'updated', 'progress', 'boardOrder', 'endDate', 'delayDays', 'updatedAt'])
    .optional()
    .describe('board | due (expectedEndDate ?? endDate) | delay | priority | updated | progress; legacy: boardOrder, endDate, delayDays, updatedAt'),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  cursor: z.string().optional(),
  include: z.string().optional().describe('comma list; "checklist" adds checklist items (ordered) to each task'),
});

const ChecklistInput = z.object({
  text: z.string().trim().min(1).max(200),
  dueDate: zDate.optional(),
  assigneeId: z.string().optional(),
});

const CreateTask = z
  .object({
    title: z.string().trim().min(1).max(100),
    label: z.enum(TASK_LABELS),
    group: z.enum(TASK_GROUPS).optional(),
    status: z.enum(TASK_STATUSES).default('todo'),
    priority: z.enum(PRIORITIES).default('medium'),
    assigneeId: z.string().min(1),
    participantIds: z.array(z.string()).default([]),
    startDate: zDate,
    endDate: zDate,
    description: z.string().max(5000).default(''),
    checklist: z.array(ChecklistInput).max(100).default([]),
  })
  .refine((v) => v.startDate <= v.endDate, { message: '종료일이 시작일보다 빨라요', path: ['endDate'] });

const PatchTask = z.object({
  status: z.enum(TASK_STATUSES).optional(),
  title: z.string().trim().min(1).max(100).optional(),
  label: z.enum(TASK_LABELS).optional(),
  group: z.enum(TASK_GROUPS).optional(),
  priority: z.enum(PRIORITIES).optional(),
  description: z.string().max(5000).optional(),
  assigneeId: z.string().min(1).optional(),
  participantIds: z.array(z.string()).optional(),
  startDate: zDate.optional(),
  endDate: zDate.optional(),
  expectedEndDate: zDate.nullable().optional(),
  baseUpdatedAt: z.string().optional().describe('optional optimistic-lock check (409 CONFLICT)'),
});

const MoveTask = z.object({
  status: z.enum(TASK_STATUSES),
  beforeTaskId: z.string().nullable().optional(),
  afterTaskId: z.string().nullable().optional(),
});

const PatchItem = z.object({
  text: z.string().trim().min(1).max(200).optional(),
  done: z.boolean().optional(),
  dueDate: zDate.optional(),
  assigneeId: z.string().min(1).optional(),
});
const ReorderItems = z.object({ itemIds: z.array(z.string()).min(1) });
const PageQuery = z.object({ cursor: z.string().optional(), limit: zLimit(20, 100) });
const ProjectActivityQuery = z.object({
  since: z.string().optional().describe('YYYY-MM-DD (that day KST and later) or ISO instant (strictly newer)'),
  types: z.string().optional().describe('comma separated activity types'),
  userId: z.string().optional().describe('actor'),
  taskId: z.string().optional(),
  cursor: z.string().optional(),
  limit: zLimit(30, 100),
});
const CommentBody = z.object({ body: z.string().trim().min(1).max(2000), mentions: z.array(z.string()).max(50).default([]) });
const EditComment = z.object({ body: z.string().trim().min(1).max(2000) });
const DependencyBody = z.object({ dependsOnTaskId: z.string().min(1) });
const MilestoneBody = z.object({ name: z.string().trim().min(1).max(50), date: zDate, group: z.enum(TASK_GROUPS).nullable().default(null) });
const PatchMilestone = MilestoneBody.partial();

const encodeCursor = (d: Date, id: string) => Buffer.from(`${d.toISOString()}|${id}`).toString('base64url');
const decodeCursor = (c?: string) => {
  if (!c) return null;
  const [iso, id] = Buffer.from(c, 'base64url').toString().split('|');
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) || !id ? null : { createdAt: d, id };
};
/** newest first, (createdAt, id) keyset */
const beforeCursor = (c: ReturnType<typeof decodeCursor>): Prisma.ActivityWhereInput =>
  c ? { OR: [{ createdAt: { lt: c.createdAt } }, { createdAt: c.createdAt, id: { lt: c.id } }] } : {};

@ApiTags('tasks')
@ApiBearerAuth()
@Controller()
export class TasksController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly tasks: TaskQueryService,
    private readonly activity: ActivityService,
    private readonly events: EventsService,
    private readonly notifications: NotificationsService,
    private readonly outbox: OutboxService,
  ) {}

  private async userName(id: string) {
    return (await this.prisma.user.findUnique({ where: { id }, select: { name: true } }))?.name ?? '알 수 없음';
  }

  private emitTask(type: string, projectId: string, data: unknown) {
    this.events.emit({ projectId, type, data });
  }

  // ---------------------------------------------------------------- list / my tasks
  @Get('projects/:projectId/tasks')
  @Doc({ summary: 'Task 목록 (6.1) — 페이지 없이 전체(최대 1000), limit을 주면 커서 페이지', permission: 'view.boards', query: ListQuery, response: S.TaskList })
  async list(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Query(zp(ListQuery)) q: z.infer<typeof ListQuery>) {
    await this.access.require(u, projectId, 'view.boards');
    return this.tasks.list(projectId, q);
  }

  @Get('projects/:projectId/my-tasks')
  @Doc({ summary: '내 작업 (6.7) — 완료 아닌, 내가 담당·참여한 Task', permission: '프로젝트 멤버', response: S.MyTasks })
  async myTasks(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) {
    await this.access.project(u, projectId);
    const { items } = await this.tasks.list(projectId, { memberId: u.id, status: ['todo', 'progress', 'review'] });
    items.sort((a, b) => effectiveEnd(a).localeCompare(effectiveEnd(b)) || a.boardOrder - b.boardOrder);
    return { items, count: items.length };
  }

  // ---------------------------------------------------------------- create
  @Post('projects/:projectId/tasks')
  @Doc({ summary: 'Task 만들기 (6.3) — 열 맨 아래에 추가', permission: 'task.create', body: CreateTask, response: S.TaskDetail, status: 201 })
  async create(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Body(zp(CreateTask)) body: z.infer<typeof CreateTask>) {
    await this.access.require(u, projectId, 'task.create');
    await this.access.assertAssignable(projectId, body.assigneeId);
    const participants = [...new Set(body.participantIds)].filter((id) => id !== body.assigneeId);
    await this.access.assertMembers(projectId, participants, 'participantIds');
    for (const [i, c] of body.checklist.entries()) if (c.assigneeId) await this.access.assertAssignable(projectId, c.assigneeId, `checklist.${i}.assigneeId`);

    const max = await this.prisma.task.aggregate({ where: { projectId, status: body.status }, _max: { boardOrder: true } });
    const task = await this.prisma.task.create({
      data: {
        projectId,
        title: body.title,
        description: body.description,
        label: body.label,
        group: body.group ?? groupOfLabel(body.label),
        status: body.status,
        priority: body.priority,
        assigneeId: body.assigneeId,
        startDate: body.startDate,
        endDate: body.endDate,
        boardOrder: (max._max.boardOrder ?? 0) + GAP,
        searchText: `${body.title} ${body.description}`.toLowerCase(),
        createdById: u.id,
        participants: { create: participants.map((userId) => ({ userId })) },
        checklist: {
          create: body.checklist.map((c, i) => ({ text: c.text, dueDate: c.dueDate ?? body.endDate, assigneeId: c.assigneeId ?? body.assigneeId, order: i + 1 })),
        },
      },
    });
    await this.outbox.task(task.id);
    await this.activity.log({ projectId, taskId: task.id, type: 'created', actor: u, text: `${actorLabel(u)}이 Task를 만들었어요` });
    if (body.assigneeId !== u.id) {
      await this.notifications.create({ userId: body.assigneeId, type: 'assigned', projectId, taskId: task.id, actorId: u.id, text: `'${task.title}' 담당자로 지정됐어요` });
    }
    const detail = await this.detail(task.id);
    this.emitTask('task.created', projectId, detail);
    return detail;
  }

  private async detail(taskId: string) {
    const row = await this.tasks.one(taskId);
    const items = await this.prisma.checklistItem.findMany({ where: { taskId }, orderBy: { order: 'asc' } });
    return toTaskDetail(row, items, today());
  }

  // ---------------------------------------------------------------- detail / patch / delete
  @Get('tasks/:taskId')
  @Doc({ summary: 'Task 상세 (6.2)', permission: 'view.boards', response: S.TaskDetail })
  async get(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string) {
    const { ctx } = await this.access.task(u, taskId);
    this.access.check(ctx, 'view.boards');
    return this.detail(taskId);
  }

  @Patch('tasks/:taskId')
  @Doc({
    summary: 'Task 수정 (6.4)',
    permission: 'status·title·label·priority·description·assigneeId·participantIds: 담당/참여면 task.editOwn, 아니면 task.editAll · startDate·endDate·expectedEndDate: project.gantt',
    body: PatchTask,
    response: S.Task,
  })
  async patch(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Body(zp(PatchTask)) body: z.infer<typeof PatchTask>) {
    const { task, ctx } = await this.access.task(u, taskId);
    const { baseUpdatedAt, startDate, endDate, expectedEndDate, ...fields } = body;
    const touchesFields = Object.values(fields).some((v) => v !== undefined);
    const touchesDates = startDate !== undefined || endDate !== undefined || expectedEndDate !== undefined;
    if (touchesFields) this.access.checkTaskEdit(ctx, task);
    if (touchesDates) this.access.check(ctx, 'project.gantt');
    if (baseUpdatedAt && ts(task.updatedAt)! > baseUpdatedAt) throw Errors.conflict();

    const s = startDate ?? task.startDate;
    const e = endDate ?? task.endDate;
    if (s > e) throw Errors.validation('종료일이 시작일보다 빨라요', [{ field: 'endDate', reason: 'BEFORE_START' }]);
    let expected = expectedEndDate === undefined ? task.expectedEndDate : expectedEndDate;
    if (expectedEndDate && expectedEndDate <= e) throw Errors.validation('예상 종료일은 종료일보다 늦어야 해요', [{ field: 'expectedEndDate', reason: 'NOT_AFTER_END' }]);
    if (expected && expected <= e) expected = null; // end moved past the old extension

    if (fields.assigneeId && fields.assigneeId !== task.assigneeId) await this.access.assertAssignable(task.projectId, fields.assigneeId);
    const assignee = fields.assigneeId ?? task.assigneeId;
    let participants: string[] | undefined;
    if (fields.participantIds) {
      participants = [...new Set(fields.participantIds)].filter((id) => id !== assignee);
      await this.access.assertMembers(task.projectId, participants, 'participantIds');
    }
    const title = fields.title ?? task.title;
    const description = fields.description ?? task.description;

    await this.prisma.task.update({
      where: { id: taskId },
      data: {
        title,
        description,
        label: fields.label,
        group: fields.group ?? (fields.label ? groupOfLabel(fields.label) : undefined),
        status: fields.status,
        priority: fields.priority,
        assigneeId: fields.assigneeId,
        startDate: s,
        endDate: e,
        expectedEndDate: expected,
        searchText: `${title} ${description}`.toLowerCase(),
        ...(participants ? { participants: { deleteMany: {}, create: participants.map((userId) => ({ userId })) } } : {}),
      },
    });
    await this.outbox.task(taskId);

    // activity + notifications
    if (fields.status && fields.status !== task.status) {
      await this.activity.log({
        projectId: task.projectId,
        taskId,
        type: 'status_changed',
        actor: u,
        text: `${actorLabel(u)}이 상태를 ${STATUS_LABEL[task.status as TaskStatus]} → ${STATUS_LABEL[fields.status]}(으)로 바꿨어요`,
        payload: { from: task.status, to: fields.status },
      });
    }
    if (fields.assigneeId && fields.assigneeId !== task.assigneeId) {
      const name = await this.userName(fields.assigneeId);
      await this.activity.log({
        projectId: task.projectId,
        taskId,
        type: 'assignee_changed',
        actor: u,
        text: `${name} 님이 '${title}' 담당자로 지정됨`,
        payload: { from: task.assigneeId, to: fields.assigneeId },
      });
      if (fields.assigneeId !== u.id) {
        await this.notifications.create({ userId: fields.assigneeId, type: 'assigned', projectId: task.projectId, taskId, actorId: u.id, text: `'${title}' 담당자로 지정됐어요` });
      }
    }
    if (s !== task.startDate || e !== task.endDate || expected !== task.expectedEndDate) {
      const span = (a: string, b: string, x: string | null) => `${a.slice(5).replace('-', '.')}~${b.slice(5).replace('-', '.')}${x ? ` (예상 ${x.slice(5).replace('-', '.')})` : ''}`;
      await this.activity.log({
        projectId: task.projectId,
        taskId,
        type: 'date_changed',
        actor: u,
        text: `${actorLabel(u)}이 기간을 ${span(task.startDate, task.endDate, task.expectedEndDate)} → ${span(s, e, expected)}(으)로 바꿨어요`,
        payload: { from: { startDate: task.startDate, endDate: task.endDate, expectedEndDate: task.expectedEndDate }, to: { startDate: s, endDate: e, expectedEndDate: expected } },
      });
    }
    const dto = await this.tasks.dto(taskId);
    this.emitTask('task.updated', task.projectId, dto);
    return dto;
  }

  @Delete('tasks/:taskId')
  @HttpCode(204)
  @Doc({ summary: 'Task 삭제 (6.5) — 다른 Task의 dependsOn에서도 제거', permission: 'task.delete', status: 204 })
  async remove(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string) {
    const { task, ctx } = await this.access.task(u, taskId);
    this.access.check(ctx, 'task.delete');
    await this.prisma.task.delete({ where: { id: taskId } }); // dependencies cascade
    await this.outbox.task(taskId, 'delete');
    await this.activity.log({ projectId: task.projectId, taskId: null, type: 'task_deleted', actor: u, text: `${actorLabel(u)}이 '${task.title}' Task를 삭제했어요`, payload: { taskId, title: task.title } });
    this.emitTask('task.deleted', task.projectId, { id: taskId });
  }

  // ---------------------------------------------------------------- move (kanban)
  @Post('tasks/:taskId/move')
  @HttpCode(200)
  @Doc({
    summary: 'Task 이동 (6.6) — afterTaskId 바로 아래 / beforeTaskId 바로 위 / 둘 다 없으면 열 맨 아래',
    permission: '담당/참여면 task.editOwn, 아니면 task.editAll',
    body: MoveTask,
    response: S.Task,
  })
  async move(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Body(zp(MoveTask)) body: z.infer<typeof MoveTask>) {
    const { task, ctx } = await this.access.task(u, taskId);
    this.access.checkTaskEdit(ctx, task);

    const order = await this.computeOrder(task.projectId, taskId, body);
    await this.prisma.task.update({ where: { id: taskId }, data: { status: body.status, boardOrder: order } });
    if (body.status !== task.status) await this.outbox.task(taskId);
    if (body.status !== task.status) {
      await this.activity.log({
        projectId: task.projectId,
        taskId,
        type: 'status_changed',
        actor: u,
        text: `${actorLabel(u)}이 상태를 ${STATUS_LABEL[task.status as TaskStatus]} → ${STATUS_LABEL[body.status]}(으)로 바꿨어요`,
        payload: { from: task.status, to: body.status },
      });
    }
    const dto = await this.tasks.dto(taskId);
    this.emitTask('task.moved', task.projectId, dto);
    return dto;
  }

  private async computeOrder(projectId: string, taskId: string, body: z.infer<typeof MoveTask>, renumbered = false): Promise<number> {
    const column = await this.prisma.task.findMany({
      where: { projectId, status: body.status, id: { not: taskId } },
      select: { id: true, boardOrder: true },
      orderBy: [{ boardOrder: 'asc' }, { createdAt: 'asc' }],
    });
    let prev: number | undefined;
    let next: number | undefined;
    if (body.afterTaskId) {
      const i = column.findIndex((t) => t.id === body.afterTaskId);
      if (i < 0) throw Errors.validation('afterTaskId가 그 열에 없어요', [{ field: 'afterTaskId', reason: 'NOT_IN_COLUMN' }]);
      prev = column[i].boardOrder;
      next = column[i + 1]?.boardOrder;
    } else if (body.beforeTaskId) {
      const i = column.findIndex((t) => t.id === body.beforeTaskId);
      if (i < 0) throw Errors.validation('beforeTaskId가 그 열에 없어요', [{ field: 'beforeTaskId', reason: 'NOT_IN_COLUMN' }]);
      next = column[i].boardOrder;
      prev = column[i - 1]?.boardOrder;
    } else {
      prev = column.at(-1)?.boardOrder;
    }
    if (prev === undefined && next === undefined) return GAP;
    if (prev === undefined) return next! - GAP;
    if (next === undefined) return prev + GAP;
    if (next - prev > 1e-6) return (prev + next) / 2;
    if (renumbered) return prev + (next - prev) / 2;
    // gap too small: renumber the column, then retry once
    await this.prisma.$transaction(column.map((t, i) => this.prisma.task.update({ where: { id: t.id }, data: { boardOrder: (i + 1) * GAP } })));
    return this.computeOrder(projectId, taskId, body, true);
  }

  // ---------------------------------------------------------------- checklist
  private async checklistResult(taskId: string, itemId?: string) {
    const row = await this.tasks.one(taskId);
    const task = toTaskProgress(row, today());
    if (!itemId) return { task };
    const item = await this.prisma.checklistItem.findUniqueOrThrow({ where: { id: itemId } });
    return { item: toChecklistItem(item), task };
  }

  private emitChecklist(projectId: string, payload: unknown) {
    this.events.emit({ projectId, type: 'checklist.updated', data: payload });
  }

  @Get('checklist-items/:itemId')
  @Doc({ summary: '체크리스트 항목 단건 (MCP용) — 항목과 소속 Task·프로젝트', permission: 'view.boards', response: S.ChecklistItemRef })
  async checklistItem(@CurrentUser() u: AuthUser, @Param('itemId') itemId: string) {
    const item = await this.prisma.checklistItem.findUnique({ where: { id: itemId }, include: { task: { select: { id: true, projectId: true } } } });
    if (!item) throw Errors.notFound('체크리스트 항목');
    await this.access.require(u, item.task.projectId, 'view.boards');
    const { task, ...row } = item;
    return { item: toChecklistItem(row), taskId: task.id, projectId: task.projectId };
  }

  @Post('tasks/:taskId/checklist')
  @Doc({ summary: '체크리스트 항목 추가 (7.1)', permission: '담당/참여면 task.checklist, 아니면 task.checklist + task.editAll', body: ChecklistInput, response: S.ChecklistMutation, status: 201 })
  async addItem(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Body(zp(ChecklistInput)) body: z.infer<typeof ChecklistInput>) {
    const { task, ctx } = await this.access.task(u, taskId);
    this.access.checkChecklistEdit(ctx, task);
    const assigneeId = body.assigneeId ?? task.assigneeId;
    if (body.assigneeId) await this.access.assertAssignable(task.projectId, body.assigneeId);
    const max = await this.prisma.checklistItem.aggregate({ where: { taskId }, _max: { order: true } });
    const item = await this.prisma.checklistItem.create({
      data: { taskId, text: body.text, dueDate: body.dueDate ?? effectiveEnd(task), assigneeId, order: (max._max.order ?? 0) + 1 },
    });
    await this.prisma.task.update({ where: { id: taskId }, data: { updatedAt: new Date() } });
    await this.outbox.task(taskId);
    const result = await this.checklistResult(taskId, item.id);
    this.emitChecklist(task.projectId, result);
    return result;
  }

  @Patch('tasks/:taskId/checklist/:itemId')
  @Doc({
    summary: '체크리스트 항목 수정·체크 (7.2) — 체크/해제만은 그 항목 담당자면 언제나 가능',
    permission: '담당/참여면 task.checklist, 아니면 task.checklist + task.editAll',
    body: PatchItem,
    response: S.ChecklistMutation,
  })
  async patchItem(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Param('itemId') itemId: string, @Body(zp(PatchItem)) body: z.infer<typeof PatchItem>) {
    const { task, ctx } = await this.access.task(u, taskId);
    const item = await this.prisma.checklistItem.findFirst({ where: { id: itemId, taskId } });
    if (!item) throw Errors.notFound('체크리스트 항목');
    const onlyToggle = body.done !== undefined && body.text === undefined && body.dueDate === undefined && body.assigneeId === undefined;
    if (!(onlyToggle && item.assigneeId === u.id)) this.access.checkChecklistEdit(ctx, task);
    if (body.assigneeId && body.assigneeId !== item.assigneeId) await this.access.assertAssignable(task.projectId, body.assigneeId);

    const doneChanged = body.done !== undefined && body.done !== item.done;
    await this.prisma.checklistItem.update({
      where: { id: itemId },
      data: {
        text: body.text,
        dueDate: body.dueDate,
        assigneeId: body.assigneeId,
        ...(doneChanged ? { done: body.done, doneAt: body.done ? new Date() : null, doneById: body.done ? u.id : null } : {}),
      },
    });
    await this.prisma.task.update({ where: { id: taskId }, data: { updatedAt: new Date() } });
    await this.outbox.task(taskId);
    const text = body.text ?? item.text;
    if (doneChanged) {
      await this.activity.log({
        projectId: task.projectId,
        taskId,
        type: body.done ? 'checklist_done' : 'checklist_undone',
        actor: u,
        text: body.done ? `${actorLabel(u)}이 '${text}'을(를) 완료했어요` : `${actorLabel(u)}이 '${text}' 체크를 해제했어요`,
        payload: { itemId },
      });
    }
    if (body.assigneeId && body.assigneeId !== item.assigneeId) {
      const name = await this.userName(body.assigneeId);
      await this.activity.log({ projectId: task.projectId, taskId, type: 'assignee_changed', actor: u, text: `${name} 님이 '${text}' 담당자로 지정됨`, payload: { itemId, from: item.assigneeId, to: body.assigneeId } });
      if (body.assigneeId !== u.id) {
        await this.notifications.create({ userId: body.assigneeId, type: 'assigned', projectId: task.projectId, taskId, actorId: u.id, text: `'${task.title}'의 '${text}' 담당자로 지정됐어요` });
      }
    }
    const result = await this.checklistResult(taskId, itemId);
    this.emitChecklist(task.projectId, result);
    return result;
  }

  @Delete('tasks/:taskId/checklist/:itemId')
  @Doc({ summary: '체크리스트 항목 삭제 (7.3)', permission: '담당/참여면 task.checklist, 아니면 task.checklist + task.editAll', response: S.ChecklistDelete })
  async deleteItem(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Param('itemId') itemId: string) {
    const { task, ctx } = await this.access.task(u, taskId);
    this.access.checkChecklistEdit(ctx, task);
    const r = await this.prisma.checklistItem.deleteMany({ where: { id: itemId, taskId } });
    if (!r.count) throw Errors.notFound('체크리스트 항목');
    await this.prisma.task.update({ where: { id: taskId }, data: { updatedAt: new Date() } });
    await this.outbox.task(taskId);
    const result = await this.checklistResult(taskId);
    this.emitChecklist(task.projectId, { ...result, deletedItemId: itemId });
    return result;
  }

  @Put('tasks/:taskId/checklist/order')
  @Doc({ summary: '체크리스트 순서 바꾸기 (7.4) — 항목 전부를 보내야 함', permission: '담당/참여면 task.checklist, 아니면 task.checklist + task.editAll', body: ReorderItems, response: S.ChecklistOrder })
  async reorder(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Body(zp(ReorderItems)) body: z.infer<typeof ReorderItems>) {
    const { task, ctx } = await this.access.task(u, taskId);
    this.access.checkChecklistEdit(ctx, task);
    const items = await this.prisma.checklistItem.findMany({ where: { taskId }, select: { id: true } });
    const current = new Set(items.map((i) => i.id));
    if (body.itemIds.length !== current.size || new Set(body.itemIds).size !== current.size || body.itemIds.some((id) => !current.has(id))) {
      throw Errors.validation('항목 목록이 실제 체크리스트와 달라요', [{ field: 'itemIds', reason: 'MISMATCH' }]);
    }
    await this.prisma.$transaction(body.itemIds.map((id, i) => this.prisma.checklistItem.update({ where: { id }, data: { order: i + 1 } })));
    const rows = await this.prisma.checklistItem.findMany({ where: { taskId }, orderBy: { order: 'asc' } });
    const result = { items: rows.map(toChecklistItem) };
    this.emitChecklist(task.projectId, { taskId, ...result });
    return result;
  }

  // ---------------------------------------------------------------- activities / comments
  @Get('tasks/:taskId/activities')
  @Doc({ summary: 'Task 활동 목록 (8.1) — 최신순, 커서', permission: 'view.boards', query: PageQuery, response: S.ActivityPage })
  async activities(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Query(zp(PageQuery)) q: z.infer<typeof PageQuery>) {
    const { ctx } = await this.access.task(u, taskId);
    this.access.check(ctx, 'view.boards');
    return this.activityPage({ taskId, ...beforeCursor(decodeCursor(q.cursor)) }, q.limit);
  }

  @Get('projects/:projectId/activities')
  @Doc({ summary: '프로젝트 활동 기록 (MCP용) — 상태·완료·댓글·일정 변경 등, 최신순', permission: 'view.boards', query: ProjectActivityQuery, response: S.ProjectActivityPage })
  async projectActivities(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Query(zp(ProjectActivityQuery)) q: z.infer<typeof ProjectActivityQuery>) {
    await this.access.require(u, projectId, 'view.boards');
    const dayOnly = !!q.since && /^\d{4}-\d{2}-\d{2}$/.test(q.since);
    const since = q.since ? new Date(dayOnly ? `${q.since}T00:00:00+09:00` : q.since) : null;
    if (since && Number.isNaN(since.getTime())) throw Errors.validation('since는 YYYY-MM-DD 또는 ISO 시각이어야 해요', [{ field: 'since', reason: 'INVALID_DATE' }]);
    const types = q.types?.split(',').map((s) => s.trim()).filter(Boolean);
    const where: Prisma.ActivityWhereInput = {
      projectId,
      ...(since ? { createdAt: dayOnly ? { gte: since } : { gt: since } } : {}),
      ...(types?.length ? { type: { in: types } } : {}),
      ...(q.userId ? { actorId: q.userId } : {}),
      ...(q.taskId ? { taskId: q.taskId } : {}),
    };
    const [page, total] = await Promise.all([
      this.activityPage({ ...where, AND: [beforeCursor(decodeCursor(q.cursor))] }, q.limit),
      this.prisma.activity.count({ where }),
    ]);
    return { ...page, total };
  }

  private async activityPage(where: Prisma.ActivityWhereInput, limit: number) {
    const rows = await this.prisma.activity.findMany({
      where,
      include: { mentions: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return { items: page.map(toActivity), nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null };
  }

  @Post('tasks/:taskId/comments')
  @Doc({ summary: '댓글 쓰기 (8.2) — 언급된 멤버에게 알림', permission: 'view.boards', body: CommentBody, response: S.Activity, status: 201 })
  async comment(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Body(zp(CommentBody)) body: z.infer<typeof CommentBody>) {
    const { task, ctx } = await this.access.task(u, taskId);
    this.access.check(ctx, 'view.boards');
    const mentions = [...new Set(body.mentions)];
    await this.access.assertMembers(task.projectId, mentions, 'mentions');
    const a = await this.activity.log({ projectId: task.projectId, taskId, type: 'comment', actor: u, text: `${actorLabel(u)}의 댓글`, commentBody: body.body, mentions });
    await this.outbox.enqueue('comment', a.id, 'upsert', taskId);
    for (const m of mentions.filter((id) => id !== u.id)) {
      await this.notifications.create({ userId: m, type: 'mention', projectId: task.projectId, taskId, actorId: u.id, text: `${u.name} 님이 '${task.title}'에서 회원님을 언급했어요` });
    }
    this.events.emit({ projectId: task.projectId, type: 'activity.created', data: a });
    return a;
  }

  private async commentCtx(u: AuthUser, activityId: string) {
    const a = await this.prisma.activity.findUnique({ where: { id: activityId } });
    if (!a || a.type !== 'comment') throw Errors.notFound('댓글');
    const ctx: ProjectCtx = await this.access.project(u, a.projectId).catch(() => {
      throw Errors.notFound('댓글');
    });
    return { a, ctx };
  }

  @Patch('comments/:activityId')
  @Doc({ summary: '댓글 수정 (8.3) — 본인만', body: EditComment, response: S.Activity })
  async editComment(@CurrentUser() u: AuthUser, @Param('activityId') id: string, @Body(zp(EditComment)) body: z.infer<typeof EditComment>) {
    const { a } = await this.commentCtx(u, id);
    if (a.actorId !== u.id) throw new AppError(403, 'PERMISSION_DENIED', '본인 댓글만 고칠 수 있어요', { permission: 'comment.own' });
    const row = await this.prisma.activity.update({ where: { id }, data: { commentBody: body.body }, include: { mentions: true } });
    await this.outbox.enqueue('comment', id, 'upsert', row.taskId);
    return toActivity(row);
  }

  @Delete('comments/:activityId')
  @HttpCode(204)
  @Doc({ summary: '댓글 삭제 (8.3) — 본인 또는 매니저 이상', status: 204 })
  async deleteComment(@CurrentUser() u: AuthUser, @Param('activityId') id: string) {
    const { a, ctx } = await this.commentCtx(u, id);
    if (a.actorId !== u.id && ROLE_RANK[ctx.role] > ROLE_RANK.manager) {
      throw new AppError(403, 'PERMISSION_DENIED', '본인 댓글만 지울 수 있어요', { permission: 'comment.own' });
    }
    await this.prisma.activity.delete({ where: { id } });
    await this.outbox.enqueue('comment', id, 'delete', a.taskId);
  }

  // ---------------------------------------------------------------- dependencies (gantt arrows)
  @Post('tasks/:taskId/dependencies')
  @HttpCode(200)
  @Doc({ summary: '선행 관계 추가 (9.3) — 순환이면 422 DEPENDENCY_CYCLE', permission: 'project.gantt', body: DependencyBody, response: S.Task })
  async addDependency(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Body(zp(DependencyBody)) body: z.infer<typeof DependencyBody>) {
    const { task, ctx } = await this.access.task(u, taskId);
    this.access.check(ctx, 'project.gantt');
    const dep = await this.prisma.task.findUnique({ where: { id: body.dependsOnTaskId } });
    if (!dep || dep.projectId !== task.projectId) throw Errors.validation('같은 프로젝트의 Task만 선행으로 지정할 수 있어요', [{ field: 'dependsOnTaskId', reason: 'NOT_IN_PROJECT' }]);
    if (dep.id === taskId) throw new AppError(422, 'DEPENDENCY_CYCLE', '자기 자신을 선행으로 지정할 수 없어요');
    // cycle: does dep (transitively) depend on task?
    const edges = await this.prisma.taskDependency.findMany({ where: { task: { projectId: task.projectId } } });
    const graph = new Map<string, string[]>();
    for (const e of edges) graph.set(e.taskId, [...(graph.get(e.taskId) ?? []), e.dependsOnId]);
    const stack = [dep.id];
    const seen = new Set<string>();
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur === taskId) throw new AppError(422, 'DEPENDENCY_CYCLE', '선행 관계가 순환돼요');
      if (seen.has(cur)) continue;
      seen.add(cur);
      stack.push(...(graph.get(cur) ?? []));
    }
    await this.prisma.taskDependency.upsert({
      where: { taskId_dependsOnId: { taskId, dependsOnId: dep.id } },
      create: { taskId, dependsOnId: dep.id },
      update: {},
    });
    await this.prisma.task.update({ where: { id: taskId }, data: { updatedAt: new Date() } });
    await this.outbox.task(taskId);
    const dto = await this.tasks.dto(taskId);
    this.emitTask('task.updated', task.projectId, dto);
    return dto;
  }

  @Delete('tasks/:taskId/dependencies/:dependsOnTaskId')
  @Doc({ summary: '선행 관계 삭제 (9.3)', permission: 'project.gantt', response: S.Task })
  async removeDependency(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Param('dependsOnTaskId') dependsOnId: string) {
    const { task, ctx } = await this.access.task(u, taskId);
    this.access.check(ctx, 'project.gantt');
    await this.prisma.taskDependency.deleteMany({ where: { taskId, dependsOnId } });
    await this.prisma.task.update({ where: { id: taskId }, data: { updatedAt: new Date() } });
    await this.outbox.task(taskId);
    const dto = await this.tasks.dto(taskId);
    this.emitTask('task.updated', task.projectId, dto);
    return dto;
  }

  // ---------------------------------------------------------------- milestones
  @Get('projects/:projectId/milestones')
  @Doc({ summary: '마일스톤 목록 (9.1)', permission: 'view.boards', response: S.MilestoneList })
  async milestones(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) {
    await this.access.require(u, projectId, 'view.boards');
    const rows = await this.prisma.milestone.findMany({ where: { projectId }, orderBy: { date: 'asc' } });
    return { items: rows.map(toMilestone) };
  }

  @Post('projects/:projectId/milestones')
  @Doc({ summary: '마일스톤 만들기 (9.2)', permission: 'project.gantt', body: MilestoneBody, response: S.Milestone, status: 201 })
  async createMilestone(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Body(zp(MilestoneBody)) body: z.infer<typeof MilestoneBody>) {
    await this.access.require(u, projectId, 'project.gantt');
    return toMilestone(await this.prisma.milestone.create({ data: { projectId, ...body } }));
  }

  @Patch('milestones/:milestoneId')
  @Doc({ summary: '마일스톤 수정 (9.2)', permission: 'project.gantt', body: PatchMilestone, response: S.Milestone })
  async patchMilestone(@CurrentUser() u: AuthUser, @Param('milestoneId') id: string, @Body(zp(PatchMilestone)) body: z.infer<typeof PatchMilestone>) {
    const m = await this.milestoneWithAccess(u, id);
    return toMilestone(await this.prisma.milestone.update({ where: { id: m.id }, data: body }));
  }

  @Delete('milestones/:milestoneId')
  @HttpCode(204)
  @Doc({ summary: '마일스톤 삭제 (9.2)', permission: 'project.gantt', status: 204 })
  async deleteMilestone(@CurrentUser() u: AuthUser, @Param('milestoneId') id: string, @Res({ passthrough: true }) _res: Response) {
    const m = await this.milestoneWithAccess(u, id);
    await this.prisma.milestone.delete({ where: { id: m.id } });
  }

  private async milestoneWithAccess(u: AuthUser, id: string) {
    const m = await this.prisma.milestone.findUnique({ where: { id } });
    if (!m) throw Errors.notFound('마일스톤');
    const ctx = await this.access.project(u, m.projectId).catch(() => {
      throw Errors.notFound('마일스톤');
    });
    this.access.check(ctx, 'project.gantt');
    return m;
  }
}

/** used by the agent module to render tasks for prompts/mocks */
export { toTask };
