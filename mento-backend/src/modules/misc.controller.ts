import { Body, Controller, Get, HttpCode, MessageEvent, Param, Post, Query, Sse } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { filter, interval, map, merge, Observable } from 'rxjs';
import { z } from 'zod';
import { config } from '../config';
import { CurrentUser, Public, type AuthUser } from '../common/auth';
import { today, ts } from '../common/dates';
import { Errors } from '../common/errors';
import { Doc, zBoolQuery, zLimit, zp } from '../common/zod';
import { S } from '../domain/schemas';
import { AccessService } from '../services/access.service';
import { EventsService } from '../services/events.service';
import { NotificationsService, toNotification } from '../services/notifications.service';
import { actorLabel } from '../services/activity.service';
import { PrismaService } from '../services/prisma.service';

const SearchQuery = z.object({ q: z.string().trim().min(2, '2자 이상 입력해 주세요').max(100), projectId: z.string().optional(), limit: zLimit(10, 50) });
const NotifQuery = z.object({ unreadOnly: zBoolQuery.optional(), cursor: z.string().optional(), limit: zLimit(20, 100) });
const NudgeBody = z.object({
  projectId: z.string().optional(),
  taskId: z.string().optional(),
  userId: z.string().min(1),
  type: z.literal('agent_nudge').default('agent_nudge'),
  text: z.string().trim().min(1).max(500),
});
const ReadBody = z.union([z.object({ ids: z.array(z.string()).min(1) }), z.object({ all: z.literal(true) })]);

@ApiTags('misc')
@Controller()
export class HealthController {
  @Public()
  @Get('health')
  @Doc({ summary: '상태 확인' })
  health() {
    return { ok: true, today: today(), agentMode: config.agentMode, time: ts(new Date()) };
  }
}

@ApiTags('search')
@ApiBearerAuth()
@Controller()
export class SearchController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  @Get('search')
  @Doc({ summary: '통합 검색 (12.1) — 내가 속한 프로젝트의 Task와 워크스페이스 사용자', query: SearchQuery, response: S.Search })
  async search(@CurrentUser() u: AuthUser, @Query(zp(SearchQuery)) q: z.infer<typeof SearchQuery>) {
    const needle = q.q.toLowerCase();
    let projectIds: string[];
    if (q.projectId) {
      const ctx = await this.access.require(u, q.projectId, 'view.boards');
      projectIds = [ctx.project.id];
    } else {
      const ms = await this.prisma.projectMember.findMany({ where: { userId: u.id, project: { archivedAt: null } }, select: { projectId: true, role: true } });
      // only projects where the caller can see boards
      const allowed: string[] = [];
      for (const m of ms) if ((await this.access.permsOf(m.projectId, m.role as never)).has('view.boards')) allowed.push(m.projectId);
      projectIds = allowed;
    }
    const tasks = await this.prisma.task.findMany({
      where: { projectId: { in: projectIds }, searchText: { contains: needle } },
      include: { project: { select: { name: true } } },
      orderBy: { updatedAt: 'desc' },
      take: q.limit,
    });
    const users = await this.prisma.user.findMany({
      where: { workspaceId: u.workspaceId, status: 'active', searchText: { contains: needle } },
      orderBy: { name: 'asc' },
      take: q.limit,
    });
    // comment hits (MCP search scope=comments); bodies are matched case-insensitively in JS (SQLite LIKE is ASCII-only)
    const commentRows = await this.prisma.activity.findMany({
      where: { projectId: { in: projectIds }, type: 'comment' },
      orderBy: { createdAt: 'desc' },
      take: 2000,
    });
    const comments = commentRows.filter((a) => (a.commentBody ?? '').toLowerCase().includes(needle)).slice(0, q.limit);
    const titles = new Map(
      (await this.prisma.task.findMany({ where: { id: { in: comments.map((c) => c.taskId).filter((x): x is string => !!x) } }, select: { id: true, title: true } })).map((t) => [t.id, t.title]),
    );
    return {
      tasks: tasks.map((t) => ({ id: t.id, projectId: t.projectId, projectName: t.project.name, title: t.title, status: t.status, assigneeId: t.assigneeId })),
      users: users.map((x) => ({ id: x.id, name: x.name, email: x.email, color: x.color })),
      comments: comments.map((a) => ({
        id: a.id,
        taskId: a.taskId,
        projectId: a.projectId,
        taskTitle: (a.taskId && titles.get(a.taskId)) || null,
        body: a.commentBody ?? '',
        actorId: a.actorId,
        createdAt: ts(a.createdAt)!,
      })),
    };
  }
}

@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly notifications: NotificationsService,
  ) {}

  @Get()
  @Doc({ summary: '알림 목록 (12.2) — 최신순, 커서', query: NotifQuery, response: S.NotificationPage })
  async list(@CurrentUser() u: AuthUser, @Query(zp(NotifQuery)) q: z.infer<typeof NotifQuery>) {
    const cursor = q.cursor ? await this.prisma.notification.findFirst({ where: { id: q.cursor, userId: u.id } }) : null;
    const rows = await this.prisma.notification.findMany({
      where: {
        userId: u.id,
        ...(q.unreadOnly ? { readAt: null } : {}),
        ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
    });
    const page = rows.slice(0, q.limit);
    return {
      items: page.map(toNotification),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
      unreadCount: await this.prisma.notification.count({ where: { userId: u.id, readAt: null } }),
    };
  }

  @Post()
  @Doc({
    summary: '알림 보내기 (MCP notify_assignee 적용) — 받는 사람의 알림 목록에 agent_nudge 추가',
    permission: 'task.editAll',
    body: NudgeBody,
    response: S.Notification,
    status: 201,
  })
  async send(@CurrentUser() u: AuthUser, @Body(zp(NudgeBody)) body: z.infer<typeof NudgeBody>) {
    let projectId = body.projectId;
    if (body.taskId) {
      const t = await this.prisma.task.findUnique({ where: { id: body.taskId }, select: { projectId: true } });
      if (!t || (projectId && t.projectId !== projectId)) throw Errors.notFound('Task');
      projectId = t.projectId;
    }
    if (!projectId) throw Errors.validation('projectId 또는 taskId가 필요해요', [{ field: 'projectId', reason: 'REQUIRED' }]);
    await this.access.require(u, projectId, 'task.editAll');
    const target = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: body.userId } } });
    if (!target) throw Errors.validation('알림 받는 사람이 프로젝트 멤버가 아니에요', [{ field: 'userId', reason: 'NOT_MEMBER' }]);
    // sent by the agent (delegated token or X-Mento-Via: agent) → "Agent(김하늘 요청): …"
    const text = u.via === 'agent' ? `${actorLabel(u)}: ${body.text}` : body.text;
    const row = await this.notifications.create({ userId: body.userId, type: body.type, projectId, taskId: body.taskId ?? null, actorId: u.id, text });
    return toNotification(row!);
  }

  @Get('unread-count')
  @Doc({ summary: '안 읽은 알림 수 (12.3)', response: S.UnreadCount })
  async unread(@CurrentUser() u: AuthUser) {
    return { unreadCount: await this.prisma.notification.count({ where: { userId: u.id, readAt: null } }) };
  }

  @Post('read')
  @HttpCode(204)
  @Doc({ summary: '읽음 처리 (12.4) — { ids } 또는 { all: true }', body: ReadBody, status: 204 })
  async read(@CurrentUser() u: AuthUser, @Body(zp(ReadBody)) body: z.infer<typeof ReadBody>) {
    await this.prisma.notification.updateMany({
      where: { userId: u.id, readAt: null, ...('ids' in body ? { id: { in: body.ids } } : {}) },
      data: { readAt: new Date() },
    });
  }
}

@ApiTags('events')
@ApiBearerAuth()
@Controller('projects/:projectId')
export class EventsController {
  constructor(
    private readonly access: AccessService,
    private readonly events: EventsService,
  ) {}

  @Sse('events')
  @Doc({
    summary: '실시간 갱신 SSE (13.4) — task.updated · task.moved · task.created · task.deleted · checklist.updated · member.updated · permissions.updated · notification.created',
    description: 'EventSource는 헤더를 못 붙이므로 `?access_token=` 쿼리도 받습니다. 25초마다 ping.',
    permission: 'view.boards',
  })
  async stream(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string): Promise<Observable<MessageEvent>> {
    await this.access.require(u, projectId, 'view.boards').catch((e) => {
      throw e ?? Errors.notFound('프로젝트');
    });
    const own = this.events.stream.pipe(
      filter((e) => (e.userId ? e.userId === u.id : e.projectId === projectId)),
      map((e) => ({ type: e.type, data: e.data as object })),
    );
    const ping = interval(25_000).pipe(map(() => ({ type: 'ping', data: { t: ts(new Date()) } })));
    return merge(own, ping);
  }
}
