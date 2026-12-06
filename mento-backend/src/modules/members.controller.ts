import { Body, Controller, Delete, Get, HttpCode, Logger, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Absence, Invitation, ProjectMember, User } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import type { Response } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { CurrentUser, type AuthUser } from '../common/auth';
import { addDays, isDate, mondayOf, today, ts, weekday, weekdayLabel } from '../common/dates';
import { ROLE_RANK, ROLES, type Role } from '../common/enums';
import { AppError, Errors } from '../common/errors';
import { Doc, zDate, zp } from '../common/zod';
import { effectiveEnd, isOverloaded, scheduleWeekStart } from '../domain/calc';
import { toUserBrief, type TaskDto } from '../domain/serializers';
import { S } from '../domain/schemas';
import { AccessService, type ProjectCtx } from '../services/access.service';
import { ActivityService, actorLabel } from '../services/activity.service';
import { EventsService } from '../services/events.service';
import { NotificationsService } from '../services/notifications.service';
import { PrismaService } from '../services/prisma.service';
import { TaskQueryService } from '../services/task-query.service';
import { toAbsence } from './users.controller';

const ROLE_KO: Record<Role, string> = { admin: '관리자', manager: '매니저', member: '멤버', viewer: '뷰어' };

const ListQuery = z.object({ q: z.string().trim().max(100).optional(), role: z.enum(ROLES).optional() });
const AssignBody = z.object({ userId: z.string().min(1), role: z.enum(ROLES) });
const RoleBody = z.object({ role: z.enum(ROLES) });
const InviteBody = z.object({ email: z.string().trim().toLowerCase().pipe(z.email('이메일 형식이 아니에요')), role: z.enum(ROLES) });
const WeekQuery = z.object({ weekStart: zDate.optional() });
const RangeQuery = z.object({ from: zDate.optional(), to: zDate.optional() });

/** absence covering `day` → its end date (status "vacation") */
export function vacationUntil(absences: Absence[], day: string): string | null {
  const cur = absences.filter((a) => a.startDate <= day && a.endDate >= day).sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
  return cur?.endDate ?? null;
}
const onVacation = (absences: Absence[], day: string) => absences.some((a) => a.startDate <= day && a.endDate >= day);

@ApiTags('members')
@ApiBearerAuth()
@Controller('projects/:projectId')
export class MembersController {
  private readonly log = new Logger('Members');

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly tasks: TaskQueryService,
    private readonly activity: ActivityService,
    private readonly events: EventsService,
    private readonly notifications: NotificationsService,
  ) {}

  // ---------------------------------------------------------------- DTO builders
  private memberDto(m: ProjectMember & { user: User }, tasks: TaskDto[], absences: Absence[], day: string) {
    const mine = tasks.filter((t) => t.assigneeId === m.userId);
    const active = mine.filter((t) => t.status !== 'done');
    const activeTaskCount = active.length;
    const until = vacationUntil(absences.filter((a) => a.userId === m.userId), day);
    return {
      projectId: m.projectId,
      userId: m.userId,
      user: toUserBrief(m.user),
      email: m.user.email,
      role: m.role as Role,
      status: until ? ('vacation' as const) : ('active' as const),
      vacationUntil: until,
      invitationId: null,
      invitedAt: null,
      activeTaskCount,
      isOverloaded: isOverloaded(activeTaskCount),
      // MCP list_members extras
      taskCount: mine.length,
      progress: mine.length ? Math.round(mine.reduce((sum, t) => sum + t.progress, 0) / mine.length) : 0,
      delayedCount: active.filter((t) => t.isDelayed).length,
    };
  }

  private inviteDto(i: Invitation) {
    return {
      projectId: i.projectId,
      userId: null,
      user: null,
      email: i.email,
      role: i.role as Role,
      status: 'invited' as const,
      vacationUntil: null,
      invitationId: i.id,
      invitedAt: ts(i.invitedAt),
      activeTaskCount: 0,
      isOverloaded: false,
      taskCount: 0,
      progress: 0,
      delayedCount: 0,
    };
  }

  private async oneMember(projectId: string, userId: string) {
    const m = await this.prisma.projectMember.findUniqueOrThrow({ where: { projectId_userId: { projectId, userId } }, include: { user: true } });
    const tasks = await this.tasks.all(projectId);
    const absences = await this.prisma.absence.findMany({ where: { userId } });
    return this.memberDto(m, tasks, absences, today());
  }

  private emitMember(projectId: string, data: unknown) {
    this.events.emit({ projectId, type: 'member.updated', data });
  }

  /** Only admins may grant or revoke the admin role (spec §10.3). */
  private checkAdminChange(ctx: ProjectCtx, from: Role | null, to: Role) {
    if ((to === 'admin' || from === 'admin') && ctx.role !== 'admin') {
      throw Errors.forbidden('member.role', '관리자 지정·해제는 관리자만 할 수 있어요');
    }
  }

  private async assertNotLastAdmin(projectId: string, userId: string) {
    const admins = await this.prisma.projectMember.findMany({ where: { projectId, role: 'admin' }, select: { userId: true } });
    if (admins.length <= 1 && admins[0]?.userId === userId) throw new AppError(422, 'LAST_ADMIN', '프로젝트에는 관리자가 최소 1명 있어야 해요');
  }

  // ---------------------------------------------------------------- list
  @Get('members')
  @Doc({ summary: '프로젝트 멤버 목록 (10.1) — 초대 대기 포함, 역할→이름순, 초대는 맨 아래', permission: 'view.boards', query: ListQuery, response: S.MemberList })
  async list(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Query(zp(ListQuery)) q: z.infer<typeof ListQuery>) {
    await this.access.require(u, projectId, 'view.boards');
    const day = today();
    const [members, invites, tasks] = await Promise.all([
      this.prisma.projectMember.findMany({ where: { projectId }, include: { user: true } }),
      this.prisma.invitation.findMany({ where: { projectId, acceptedAt: null }, orderBy: { invitedAt: 'asc' } }),
      this.tasks.all(projectId),
    ]);
    const absences = await this.prisma.absence.findMany({ where: { userId: { in: members.map((m) => m.userId) }, endDate: { gte: day } } });
    const needle = q.q?.toLowerCase();
    const items = [
      ...members
        .filter((m) => (!q.role || m.role === q.role) && (!needle || m.user.searchText.includes(needle) || m.user.email.includes(needle)))
        .sort((a, b) => ROLE_RANK[a.role as Role] - ROLE_RANK[b.role as Role] || a.user.name.localeCompare(b.user.name, 'ko'))
        .map((m) => this.memberDto(m, tasks, absences, day)),
      ...invites.filter((i) => (!q.role || i.role === q.role) && (!needle || i.email.includes(needle))).map((i) => this.inviteDto(i)),
    ];
    return { items, summary: { memberCount: members.length, invitedCount: invites.length } };
  }

  // ---------------------------------------------------------------- assign existing user
  @Post('members')
  @Doc({ summary: '기존 사용자 할당 (10.2) — 이미 멤버면 409 ALREADY_MEMBER', permission: 'member.invite', body: AssignBody, response: S.ProjectMember, status: 201 })
  async assign(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Body(zp(AssignBody)) body: z.infer<typeof AssignBody>) {
    const ctx = await this.access.require(u, projectId, 'member.invite');
    this.checkAdminChange(ctx, null, body.role);
    const user = await this.prisma.user.findUnique({ where: { id: body.userId } });
    if (!user || user.workspaceId !== u.workspaceId || user.status !== 'active') throw Errors.notFound('사용자');
    return this.addMember(u, ctx, user, body.role);
  }

  private async addMember(u: AuthUser, ctx: ProjectCtx, user: User, role: Role) {
    const projectId = ctx.project.id;
    const exists = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: user.id } } });
    if (exists) throw new AppError(409, 'ALREADY_MEMBER', '이미 프로젝트 멤버예요');
    await this.prisma.projectMember.create({ data: { projectId, userId: user.id, role } });
    await this.activity.log({ projectId, type: 'member_added', actor: u, text: `${actorLabel(u)}이 ${user.name} 님을 ${ROLE_KO[role]}(으)로 추가했어요`, payload: { userId: user.id, role } });
    if (user.id !== u.id) {
      await this.notifications.create({ userId: user.id, type: 'invited', projectId, actorId: u.id, text: `'${ctx.project.name}' 프로젝트에 ${ROLE_KO[role]}(으)로 추가됐어요` });
    }
    const dto = await this.oneMember(projectId, user.id);
    this.emitMember(projectId, dto);
    return dto;
  }

  // ---------------------------------------------------------------- role change / remove (memberKey = userId | invitationId)
  @Patch('members/:memberKey')
  @Doc({
    summary: '역할 변경 (10.3) — memberKey = userId 또는 invitationId. 마지막 관리자면 422 LAST_ADMIN, 관리자 지정·해제는 관리자만',
    permission: 'member.role',
    body: RoleBody,
    response: S.ProjectMember,
  })
  async changeRole(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Param('memberKey') key: string, @Body(zp(RoleBody)) body: z.infer<typeof RoleBody>) {
    const ctx = await this.access.require(u, projectId, 'member.role');
    const member = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: key } }, include: { user: true } });
    if (member) {
      const from = member.role as Role;
      this.checkAdminChange(ctx, from, body.role);
      if (from === 'admin' && body.role !== 'admin') await this.assertNotLastAdmin(projectId, key);
      if (from !== body.role) {
        await this.prisma.projectMember.update({ where: { id: member.id }, data: { role: body.role } });
        await this.activity.log({
          projectId,
          type: 'role_changed',
          actor: u,
          text: `${actorLabel(u)}이 ${member.user.name} 님의 역할을 ${ROLE_KO[from]} → ${ROLE_KO[body.role]}(으)로 바꿨어요`,
          payload: { userId: key, from, to: body.role },
        });
      }
      const dto = await this.oneMember(projectId, key);
      this.emitMember(projectId, dto);
      return dto;
    }
    const inv = await this.prisma.invitation.findFirst({ where: { id: key, projectId, acceptedAt: null } });
    if (!inv) throw Errors.notFound('멤버');
    this.checkAdminChange(ctx, inv.role as Role, body.role);
    const updated = await this.prisma.invitation.update({ where: { id: inv.id }, data: { role: body.role } });
    const dto = this.inviteDto(updated);
    this.emitMember(projectId, dto);
    return dto;
  }

  @Delete('members/:memberKey')
  @Doc({
    summary: '멤버 제외 (10.4) — 담당 Task가 있으면 200 { orphanedTaskCount }, 없으면 204',
    permission: 'member.remove',
    response: S.MemberRemoved,
  })
  async remove(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Param('memberKey') key: string, @Res({ passthrough: true }) res: Response) {
    const ctx = await this.access.require(u, projectId, 'member.remove');
    const member = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: key } }, include: { user: true } });
    if (!member) {
      const inv = await this.prisma.invitation.findFirst({ where: { id: key, projectId, acceptedAt: null } });
      if (!inv) throw Errors.notFound('멤버');
      await this.prisma.invitation.delete({ where: { id: inv.id } });
      this.emitMember(projectId, { removed: key });
      res.status(204);
      return;
    }
    if (member.role === 'admin') {
      this.checkAdminChange(ctx, 'admin', 'viewer');
      await this.assertNotLastAdmin(projectId, key);
    }
    await this.prisma.projectMember.delete({ where: { id: member.id } });
    await this.activity.log({ projectId, type: 'member_removed', actor: u, text: `${actorLabel(u)}이 ${member.user.name} 님을 프로젝트에서 제외했어요`, payload: { userId: key, role: member.role } });
    this.emitMember(projectId, { removed: key });
    const orphaned = await this.prisma.task.count({ where: { projectId, assigneeId: key, status: { not: 'done' } } });
    if (!orphaned) {
      res.status(204);
      return;
    }
    res.status(200);
    return { orphanedTaskCount: orphaned };
  }

  // ---------------------------------------------------------------- invitations
  @Post('invitations')
  @Doc({
    summary: '이메일 초대 (10.5) — 가입한 이메일이면 바로 할당(status active). 초대 대기 중이면 409 ALREADY_INVITED',
    permission: 'member.invite',
    body: InviteBody,
    response: S.ProjectMember,
    status: 201,
  })
  async invite(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Body(zp(InviteBody)) body: z.infer<typeof InviteBody>) {
    const ctx = await this.access.require(u, projectId, 'member.invite');
    this.checkAdminChange(ctx, null, body.role);
    const user = await this.prisma.user.findUnique({ where: { email: body.email } });
    if (user && user.status === 'active' && user.workspaceId === u.workspaceId) return this.addMember(u, ctx, user, body.role);
    const pending = await this.prisma.invitation.findFirst({ where: { projectId, email: body.email, acceptedAt: null } });
    if (pending) throw new AppError(409, 'ALREADY_INVITED', '이미 초대한 이메일이에요');
    const inv = await this.prisma.invitation.create({
      data: { projectId, email: body.email, role: body.role, token: randomBytes(24).toString('base64url'), invitedById: u.id },
    });
    this.logInviteLink(inv);
    await this.activity.log({ projectId, type: 'invited', actor: u, text: `${actorLabel(u)}이 ${body.email}을(를) ${ROLE_KO[body.role]}(으)로 초대했어요`, payload: { email: body.email, role: body.role } });
    const dto = this.inviteDto(inv);
    this.emitMember(projectId, dto);
    return dto;
  }

  /** No mail server in demo mode: the accept link is logged. */
  private logInviteLink(inv: Invitation) {
    this.log.log(`invitation for ${inv.email}: POST ${config.backendPublicUrl}/auth/invitations/${inv.token}/accept`);
  }

  @Post('invitations/:invitationId/resend')
  @HttpCode(200)
  @Doc({ summary: '초대 재전송 (10.6) — 10분에 한 번, 넘으면 429', permission: 'member.invite', response: S.ProjectMember })
  async resend(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Param('invitationId') id: string) {
    await this.access.require(u, projectId, 'member.invite');
    const inv = await this.prisma.invitation.findFirst({ where: { id, projectId, acceptedAt: null } });
    if (!inv) throw Errors.notFound('초대');
    const elapsed = (Date.now() - inv.invitedAt.getTime()) / 1000;
    if (elapsed < 600) throw Errors.rateLimited(600 - elapsed, '초대는 10분에 한 번만 다시 보낼 수 있어요');
    const updated = await this.prisma.invitation.update({ where: { id }, data: { invitedAt: new Date() } });
    this.logInviteLink(updated);
    return this.inviteDto(updated);
  }

  @Delete('invitations/:invitationId')
  @HttpCode(204)
  @Doc({ summary: '초대 취소 (10.6)', permission: 'member.invite', status: 204 })
  async cancelInvite(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Param('invitationId') id: string) {
    await this.access.require(u, projectId, 'member.invite');
    const r = await this.prisma.invitation.deleteMany({ where: { id, projectId, acceptedAt: null } });
    if (!r.count) throw Errors.notFound('초대');
    this.emitMember(projectId, { removed: id });
  }

  // ---------------------------------------------------------------- schedule
  @Get('schedule/weekly')
  @Doc({
    summary: '이번 주 팀원 일정 (10.7) — 평일 5일. weekStart 생략 시 이번 주(주말이면 다음 주)',
    permission: 'view.schedule',
    query: WeekQuery,
    response: S.WeeklySchedule,
  })
  async weekly(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Query(zp(WeekQuery)) q: z.infer<typeof WeekQuery>) {
    await this.access.require(u, projectId, 'view.schedule');
    const weekStart = q.weekStart && isDate(q.weekStart) ? mondayOf(q.weekStart) : scheduleWeekStart(today());
    const days = [0, 1, 2, 3, 4].map((i) => addDays(weekStart, i));
    const members = await this.prisma.projectMember.findMany({ where: { projectId }, include: { user: true }, orderBy: { joinedAt: 'asc' } });
    const tasks = await this.tasks.all(projectId);
    const absences = await this.prisma.absence.findMany({ where: { userId: { in: members.map((m) => m.userId) }, endDate: { gte: days[0] }, startDate: { lte: days[4] } } });
    return {
      weekStart,
      days: days.map((date) => ({ date, label: weekdayLabel(date) })),
      rows: members
        .sort((a, b) => ROLE_RANK[a.role as Role] - ROLE_RANK[b.role as Role] || a.joinedAt.getTime() - b.joinedAt.getTime())
        .map((m) => ({ userId: m.userId, cells: this.cells(m.userId, days, tasks, absences) })),
      heavyThreshold: config.heavyThreshold,
    };
  }

  private cells(userId: string, days: string[], tasks: TaskDto[], absences: Absence[]) {
    const mine = tasks.filter((t) => t.assigneeId === userId && t.status !== 'done');
    const abs = absences.filter((a) => a.userId === userId);
    return days.map((date) => {
      const vacation = onVacation(abs, date);
      const n = mine.filter((t) => t.startDate <= date && effectiveEnd(t) >= date).length;
      return { date, taskCount: vacation || n === 0 ? null : n, vacation };
    });
  }

  @Get('members/:userId/status')
  @Doc({
    summary: '팀원 한 명의 현황 (MCP get_member_status) — 기간 내 진행 중 Task, 지연, 휴가, 평일별 건수. 기본 기간: 이번 주(주말이면 다음 주) 월~금',
    permission: 'view.boards + view.schedule',
    query: RangeQuery,
    response: S.MemberStatus,
  })
  async memberStatus(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Param('userId') userId: string, @Query(zp(RangeQuery)) q: z.infer<typeof RangeQuery>) {
    const ctx = await this.access.require(u, projectId, 'view.boards');
    this.access.check(ctx, 'view.schedule');
    const m = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } }, include: { user: true } });
    if (!m) throw Errors.notFound('팀원');
    const day = today();
    const from = q.from ?? scheduleWeekStart(day);
    const to = q.to ?? addDays(from, 4);
    if (from > to) throw Errors.validation('종료일이 시작일보다 빨라요', [{ field: 'to', reason: 'BEFORE_START' }]);
    const all = await this.tasks.all(projectId);
    const allAbs = await this.prisma.absence.findMany({ where: { userId }, orderBy: { startDate: 'asc' } });
    const member = this.memberDto(m, all, allAbs, day);
    const mine = all.filter((t) => t.assigneeId === userId);
    const open = mine.filter((t) => t.status !== 'done');
    const inRange = open.filter((t) => t.startDate <= to && effectiveEnd(t) >= from).sort((a, b) => effectiveEnd(a).localeCompare(effectiveEnd(b)));
    const days: string[] = [];
    for (let d = from; d <= to && days.length < 62; d = addDays(d, 1)) if (weekday(d) >= 1 && weekday(d) <= 5) days.push(d);
    // the absence that covers today, else the next one
    const vac = allAbs.find((a) => a.startDate <= day && a.endDate >= day) ?? allAbs.find((a) => a.startDate > day) ?? null;
    return {
      member,
      range: { from, to },
      tasks: inRange,
      delayedTasks: open.filter((t) => t.isDelayed).sort((a, b) => b.delayDays - a.delayDays),
      vacation: vac ? { from: vac.startDate, until: vac.endDate } : null,
      days: days.map((date) => ({
        date,
        label: weekdayLabel(date),
        taskCount: inRange.filter((t) => t.startDate <= date && effectiveEnd(t) >= date).length || null,
        vacation: onVacation(allAbs, date),
      })),
      heavyThreshold: config.heavyThreshold,
      // extras
      openTaskCount: open.length,
      delayedCount: open.filter((t) => t.isDelayed).length,
      isOverloaded: isOverloaded(open.length),
      absences: allAbs.filter((a) => a.endDate >= from && a.startDate <= to).map(toAbsence),
    };
  }
}
