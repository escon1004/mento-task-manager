import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, requireWorkspaceAdmin, type AuthUser } from '../common/auth';
import { isDate, mondayOf, ts } from '../common/dates';
import { ROLES, type Role } from '../common/enums';
import { Errors } from '../common/errors';
import { DEFAULT_MATRIX, PERMISSION_DEFS, PERMISSION_IDS, ROLE_INFO, type Permission } from '../common/permissions';
import { Doc, zColor, zDate, zp } from '../common/zod';
import { progressOf } from '../domain/calc';
import { toProject } from '../domain/serializers';
import { S } from '../domain/schemas';
import { AccessService, type ProjectCtx } from '../services/access.service';
import { ActivityService, actorLabel } from '../services/activity.service';
import { DashboardService } from '../services/dashboard.service';
import { EventsService } from '../services/events.service';
import { PrismaService } from '../services/prisma.service';

const ProjectBase = z.object({
  name: z.string().trim().min(1).max(50),
  description: z.string().max(500).default(''),
  startDate: zDate,
  endDate: zDate,
  color: zColor,
  mark: z.string().trim().min(1).max(2).optional(),
});
const CreateProject = ProjectBase.extend({
  members: z.array(z.object({ userId: z.string().min(1), role: z.enum(ROLES) })).default([]),
}).superRefine((v, ctx) => {
  if (v.startDate > v.endDate) ctx.addIssue({ code: 'custom', path: ['endDate'], message: '종료일이 시작일보다 빨라요' });
  const ids = v.members.map((m) => m.userId);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path: ['members'], message: '같은 팀원이 두 번 들어 있어요' });
});
const PatchProject = ProjectBase.partial().extend({ baseUpdatedAt: z.string().optional() });
const TrendQuery = z.object({ weeks: z.coerce.number().int().min(1).max(12).default(4) });
const ListQuery = z.object({ q: z.string().trim().max(100).optional(), includeArchived: z.enum(['true', 'false']).optional() });
const WeekQuery = z.object({ weekStart: zDate.optional() });
const SavePermissions = z.object({
  matrix: z.record(z.string(), z.object({ admin: z.boolean(), manager: z.boolean(), member: z.boolean(), viewer: z.boolean() })),
  baseUpdatedAt: z.string().nullable().optional(),
});

const markOf = (name: string) => {
  const c = [...name.trim()][0] ?? '?';
  return c.toUpperCase();
};

@ApiTags('projects')
@ApiBearerAuth()
@Controller('projects')
export class ProjectsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly dashboardSvc: DashboardService,
    private readonly activity: ActivityService,
    private readonly events: EventsService,
  ) {}

  private async projectDto(projectId: string, userId: string) {
    const m = await this.prisma.projectMember.findUniqueOrThrow({
      where: { projectId_userId: { projectId, userId } },
      include: { project: { include: { _count: { select: { members: true, tasks: true } } } } },
    });
    const progress = (await this.progressByProject([projectId])).get(projectId) ?? 0;
    return {
      ...toProject(m.project, {
        myRole: m.role,
        lastOpenedAt: m.lastOpenedAt,
        memberCount: m.project._count.members,
        taskCount: m.project._count.tasks,
      }),
      progress,
    };
  }

  /** project id → average task progress (same rule as tasks: round(done/total×100), empty checklist → done ? 100 : 0) */
  private async progressByProject(projectIds: string[]) {
    const tasks = await this.prisma.task.findMany({ where: { projectId: { in: projectIds } }, select: { projectId: true, status: true, checklist: { select: { done: true } } } });
    const acc = new Map<string, { sum: number; n: number }>();
    for (const t of tasks) {
      const total = t.checklist.length;
      const p = progressOf(t.checklist.filter((c) => c.done).length, total, t.status);
      const a = acc.get(t.projectId) ?? { sum: 0, n: 0 };
      acc.set(t.projectId, { sum: a.sum + p, n: a.n + 1 });
    }
    return new Map([...acc].map(([id, a]) => [id, Math.round(a.sum / a.n)]));
  }

  @Get()
  @Doc({ summary: '내 프로젝트 목록 (4.1) — lastOpenedAt 최신순, 연 적 없으면 이름순', query: ListQuery, response: S.ProjectList })
  async list(@CurrentUser() u: AuthUser, @Query(zp(ListQuery)) q: z.infer<typeof ListQuery>) {
    const rows = await this.prisma.projectMember.findMany({
      where: {
        userId: u.id,
        project: {
          workspaceId: u.workspaceId,
          ...(q.includeArchived === 'true' ? {} : { archivedAt: null }),
          ...(q.q ? { searchText: { contains: q.q.toLowerCase() } } : {}),
        },
      },
      include: { project: { include: { _count: { select: { members: true, tasks: true } } } } },
    });
    const progress = await this.progressByProject(rows.map((r) => r.projectId));
    const items = rows.map((m) => ({
      ...toProject(m.project, { myRole: m.role, lastOpenedAt: m.lastOpenedAt, memberCount: m.project._count.members, taskCount: m.project._count.tasks }),
      progress: progress.get(m.projectId) ?? 0,
    }));
    items.sort((a, b) => {
      if (a.lastOpenedAt && b.lastOpenedAt) return b.lastOpenedAt.localeCompare(a.lastOpenedAt);
      if (a.lastOpenedAt || b.lastOpenedAt) return a.lastOpenedAt ? -1 : 1;
      return a.name.localeCompare(b.name, 'ko');
    });
    return { items };
  }

  @Post()
  @Doc({ summary: '프로젝트 만들기 (4.2)', permission: 'workspace admin', body: CreateProject, response: S.Project, status: 201 })
  async create(@CurrentUser() u: AuthUser, @Body(zp(CreateProject)) body: z.infer<typeof CreateProject>) {
    requireWorkspaceAdmin(u);
    const members = new Map<string, Role>(body.members.map((m) => [m.userId, m.role]));
    members.set(u.id, 'admin'); // creator is always admin
    const found = await this.prisma.user.count({ where: { id: { in: [...members.keys()] }, workspaceId: u.workspaceId, status: 'active' } });
    if (found !== members.size) throw Errors.validation('워크스페이스에 없는 팀원이 있어요', [{ field: 'members', reason: 'UNKNOWN_USER' }]);

    const now = new Date();
    const project = await this.prisma.project.create({
      data: {
        workspaceId: u.workspaceId,
        name: body.name,
        mark: body.mark ?? markOf(body.name),
        description: body.description,
        color: body.color.toUpperCase(),
        startDate: body.startDate,
        endDate: body.endDate,
        searchText: `${body.name} ${body.description}`.toLowerCase(),
        createdById: u.id,
        permissionsUpdatedById: u.id,
        members: {
          create: [...members].map(([userId, role]) => ({ userId, role, lastOpenedAt: userId === u.id ? now : null })),
        },
        rolePermissions: {
          create: PERMISSION_IDS.flatMap((p) => ROLES.map((role) => ({ role, permission: p, allowed: DEFAULT_MATRIX[p][role] }))),
        },
      },
    });
    await this.activity.log({ projectId: project.id, type: 'project_created', actor: u, text: `${actorLabel(u)}이 프로젝트를 만들었어요` });
    return this.projectDto(project.id, u.id);
  }

  @Get(':projectId')
  @Doc({ summary: '프로젝트 상세 (4.3)', permission: '프로젝트 멤버', response: S.Project })
  async get(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) {
    await this.access.project(u, projectId);
    return this.projectDto(projectId, u.id);
  }

  @Patch(':projectId')
  @Doc({ summary: '프로젝트 수정 (4.4)', permission: 'project.edit', body: PatchProject, response: S.Project })
  async patch(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Body(zp(PatchProject)) body: z.infer<typeof PatchProject>) {
    const ctx = await this.access.require(u, projectId, 'project.edit');
    const p = ctx.project;
    if (body.baseUpdatedAt && ts(p.updatedAt)! > body.baseUpdatedAt) throw Errors.conflict();
    const start = body.startDate ?? p.startDate;
    const end = body.endDate ?? p.endDate;
    if (start > end) throw Errors.validation('종료일이 시작일보다 빨라요', [{ field: 'endDate', reason: 'BEFORE_START' }]);
    const name = body.name ?? p.name;
    const description = body.description ?? p.description;
    await this.prisma.project.update({
      where: { id: projectId },
      data: {
        name,
        description,
        startDate: start,
        endDate: end,
        color: body.color?.toUpperCase(),
        mark: body.mark ?? (body.name ? markOf(body.name) : undefined),
        searchText: `${name} ${description}`.toLowerCase(),
      },
    });
    return this.projectDto(projectId, u.id);
  }

  @Post(':projectId/open')
  @HttpCode(204)
  @Doc({ summary: '프로젝트 열기 기록 (4.5)', permission: '프로젝트 멤버', status: 204 })
  async open(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) {
    await this.access.project(u, projectId);
    await this.prisma.projectMember.update({ where: { projectId_userId: { projectId, userId: u.id } }, data: { lastOpenedAt: new Date() } });
  }

  @Post(':projectId/archive')
  @HttpCode(204)
  @Doc({ summary: '프로젝트 보관 (4.6)', permission: 'project.archive', status: 204 })
  async archive(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) {
    await this.access.require(u, projectId, 'project.archive');
    await this.prisma.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
    await this.activity.log({ projectId, type: 'project_archived', actor: u, text: `${actorLabel(u)}이 프로젝트를 보관했어요` });
  }

  @Delete(':projectId')
  @HttpCode(204)
  @Doc({ summary: '프로젝트 삭제 (4.6) — 보관된 프로젝트만', permission: 'project.archive', status: 204 })
  async remove(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) {
    const ctx = await this.access.require(u, projectId, 'project.archive');
    if (!ctx.project.archivedAt) throw Errors.validation('보관된 프로젝트만 삭제할 수 있어요', [{ field: 'archivedAt', reason: 'NOT_ARCHIVED' }]);
    await this.prisma.project.delete({ where: { id: projectId } });
  }

  @Get(':projectId/dashboard')
  @Doc({ summary: '대시보드 요약 (5.1)', permission: 'view.boards', query: WeekQuery, response: S.Dashboard })
  async dashboard(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Query(zp(WeekQuery)) q: z.infer<typeof WeekQuery>) {
    await this.access.require(u, projectId, 'view.boards');
    return this.dashboardSvc.dashboard(projectId, q.weekStart && isDate(q.weekStart) ? mondayOf(q.weekStart) : undefined);
  }

  @Get(':projectId/overview')
  @Doc({ summary: 'Agent용 프로젝트 요약 (MCP get_project_summary)', permission: 'view.boards', response: S.Overview })
  async overview(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) {
    await this.access.require(u, projectId, 'view.boards');
    return { project: await this.projectDto(projectId, u.id), ...(await this.dashboardSvc.overview(projectId)) };
  }

  @Get(':projectId/progress-trend')
  @Doc({ summary: '주별 진행 추이 (MCP get_progress_trend) — 체크리스트 완료 수, 완료로 옮긴 Task 수, 누적 %', permission: 'view.boards', query: TrendQuery, response: S.ProgressTrend })
  async progressTrend(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Query(zp(TrendQuery)) q: z.infer<typeof TrendQuery>) {
    await this.access.require(u, projectId, 'view.boards');
    return this.dashboardSvc.progressTrend(projectId, q.weeks);
  }

  // ---- permissions (spec §11) ----
  private async permissionsDto(ctx: Pick<ProjectCtx, 'project'>) {
    const projectId = ctx.project.id;
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const matrix = await this.access.matrix(projectId);
    const members = await this.prisma.projectMember.groupBy({ by: ['role'], where: { projectId }, _count: true });
    const invites = await this.prisma.invitation.groupBy({ by: ['role'], where: { projectId, acceptedAt: null }, _count: true });
    const countOf = (role: Role) =>
      (members.find((m) => m.role === role)?._count ?? 0) + (invites.find((i) => i.role === role)?._count ?? 0);
    return {
      roles: ROLES.map((role) => ({ role, ...ROLE_INFO[role], memberCount: countOf(role), locked: role === 'admin' })),
      definitions: PERMISSION_DEFS.map((d) => ({ ...d })),
      matrix,
      updatedAt: ts(project.permissionsUpdatedAt)!,
      updatedBy: project.permissionsUpdatedById ?? null,
    };
  }

  @Get(':projectId/permissions')
  @Doc({ summary: '역할별 권한표 (11.1)', permission: '프로젝트 멤버', response: S.Permissions })
  async permissions(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) {
    return this.permissionsDto(await this.access.project(u, projectId));
  }

  @Put(':projectId/permissions')
  @Doc({ summary: '권한표 저장 (11.2) — 관리자 열은 항상 true, baseUpdatedAt 충돌 시 409', permission: 'member.role', body: SavePermissions, response: S.Permissions })
  async savePermissions(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Body(zp(SavePermissions)) body: z.infer<typeof SavePermissions>) {
    const ctx = await this.access.require(u, projectId, 'member.role');
    const unknown = Object.keys(body.matrix).filter((k) => !(PERMISSION_IDS as string[]).includes(k));
    if (unknown.length) throw Errors.validation('알 수 없는 권한이에요', unknown.map((k) => ({ field: `matrix.${k}`, reason: 'UNKNOWN_PERMISSION' })));
    if (body.baseUpdatedAt && ts(ctx.project.permissionsUpdatedAt)! > body.baseUpdatedAt) {
      throw Errors.conflict('다른 사람이 먼저 권한을 바꿨어요. 최신 권한표를 확인해 주세요', { latest: await this.permissionsDto(ctx) });
    }
    const before = await this.access.matrix(projectId);
    await this.prisma.$transaction([
      ...Object.entries(body.matrix).flatMap(([perm, row]) =>
        ROLES.map((role) =>
          this.prisma.rolePermission.upsert({
            where: { projectId_role_permission: { projectId, role, permission: perm } },
            create: { projectId, role, permission: perm, allowed: role === 'admin' ? true : row[role] },
            update: { allowed: role === 'admin' ? true : row[role] },
          }),
        ),
      ),
      this.prisma.project.update({ where: { id: projectId }, data: { permissionsUpdatedAt: new Date(), permissionsUpdatedById: u.id } }),
    ]);
    const changed = Object.keys(body.matrix).filter((p) => ROLES.some((r) => r !== 'admin' && before[p as Permission][r] !== body.matrix[p][r]));
    await this.activity.log({
      projectId,
      type: 'permissions_changed',
      actor: u,
      text: `${actorLabel(u)}이 권한 ${changed.length}개를 바꿨어요`,
      payload: { before: Object.fromEntries(changed.map((p) => [p, before[p as Permission]])), after: Object.fromEntries(changed.map((p) => [p, body.matrix[p]])) },
    });
    const dto = await this.permissionsDto(ctx);
    this.events.emit({ projectId, type: 'permissions.updated', data: dto });
    return dto;
  }

  @Get(':projectId/me/permissions')
  @Doc({ summary: '내 권한 (11.3)', permission: '프로젝트 멤버', response: S.MyPermissions })
  async myPermissions(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) {
    const ctx = await this.access.project(u, projectId);
    return { role: ctx.role, permissions: PERMISSION_IDS.filter((p) => ctx.perms.has(p)) };
  }
}
