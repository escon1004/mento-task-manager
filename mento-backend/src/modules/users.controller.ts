import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Absence } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, requireWorkspaceAdmin, type AuthUser } from '../common/auth';
import { today, ts } from '../common/dates';
import { Errors } from '../common/errors';
import { Doc, zDate, zp } from '../common/zod';
import { toUser, toUserBrief } from '../domain/serializers';
import { S } from '../domain/schemas';
import { PrismaService } from '../services/prisma.service';

export const toAbsence = (a: Absence) => ({ id: a.id, userId: a.userId, startDate: a.startDate, endDate: a.endDate, note: a.note, createdAt: ts(a.createdAt)! });

const UsersQuery = z.object({ q: z.string().trim().max(100).optional(), excludeProjectId: z.string().optional() });
const PatchMe = z.object({ name: z.string().trim().min(1).max(50).optional(), job: z.string().trim().max(50).optional() });
const AbsenceBody = z
  .object({ startDate: zDate, endDate: zDate, note: z.string().max(200).default('') })
  .refine((v) => v.startDate <= v.endDate, { message: '종료일이 시작일보다 빨라요', path: ['endDate'] });

@ApiTags('me')
@ApiBearerAuth()
@Controller()
export class UsersController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('me')
  @Doc({ summary: '내 정보 (3.1)', response: S.Me })
  async me(@CurrentUser() u: AuthUser) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: u.id }, include: { workspace: true } });
    return { user: toUser(user), workspace: { id: user.workspace.id, name: user.workspace.name, myRole: u.workspaceRole } };
  }

  @Patch('me')
  @Doc({ summary: '내 정보 수정 (3.2)', body: PatchMe, response: S.User })
  async patchMe(@CurrentUser() u: AuthUser, @Body(zp(PatchMe)) body: z.infer<typeof PatchMe>) {
    const cur = await this.prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    const name = body.name ?? cur.name;
    const user = await this.prisma.user.update({ where: { id: u.id }, data: { ...body, searchText: `${name} ${cur.email}`.toLowerCase() } });
    return toUser(user);
  }

  @Get('members')
  @Doc({
    summary: '내가 속한 모든 프로젝트의 멤버 (사용자 기준 중복 제거) — 프로젝트별 역할 포함',
    description: '프로젝트마다 /projects/{id}/members를 부르지 않도록 한 번에 모아 줍니다. 초대 대기는 포함하지 않아요.',
    response: S.WorkspaceMembers,
  })
  async members(@CurrentUser() u: AuthUser) {
    const mine = await this.prisma.projectMember.findMany({ where: { userId: u.id, project: { workspaceId: u.workspaceId, archivedAt: null } }, select: { projectId: true } });
    const rows = await this.prisma.projectMember.findMany({
      where: { projectId: { in: mine.map((m) => m.projectId) } },
      include: { user: { include: { absences: true } }, project: { select: { id: true, name: true } } },
    });
    const day = today();
    const byUser = new Map<string, { user: ReturnType<typeof toUserBrief>; status: 'active' | 'vacation'; vacationUntil: string | null; projects: { projectId: string; projectName: string; role: string }[] }>();
    for (const r of rows) {
      let e = byUser.get(r.userId);
      if (!e) {
        const cur = r.user.absences.filter((a) => a.startDate <= day && a.endDate >= day).sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
        e = { user: toUserBrief(r.user), status: cur ? 'vacation' : 'active', vacationUntil: cur?.endDate ?? null, projects: [] };
        byUser.set(r.userId, e);
      }
      e.projects.push({ projectId: r.project.id, projectName: r.project.name, role: r.role });
    }
    const items = [...byUser.values()].sort((a, b) => a.user.name.localeCompare(b.user.name, 'ko'));
    return { items, total: items.length };
  }

  @Get('users')
  @Doc({ summary: '워크스페이스 사용자 목록 (3.3)', query: UsersQuery, response: S.UserList })
  async users(@CurrentUser() u: AuthUser, @Query(zp(UsersQuery)) q: z.infer<typeof UsersQuery>) {
    const users = await this.prisma.user.findMany({
      where: {
        workspaceId: u.workspaceId,
        status: { not: 'disabled' },
        ...(q.q ? { searchText: { contains: q.q.toLowerCase() } } : {}),
        ...(q.excludeProjectId ? { memberships: { none: { projectId: q.excludeProjectId } } } : {}),
      },
      include: { _count: { select: { memberships: true } } },
      orderBy: { name: 'asc' },
    });
    return { items: users.map((x) => ({ ...toUserBrief(x), projectCount: x._count.memberships })) };
  }

  // ---- absences (decision §17-3) ----
  @Get('me/absences')
  @Doc({ summary: '내 휴가 목록', response: S.AbsenceList })
  async myAbsences(@CurrentUser() u: AuthUser) {
    return this.listAbsences(u.id);
  }

  @Post('me/absences')
  @Doc({ summary: '내 휴가 등록', body: AbsenceBody, response: S.Absence, status: 201 })
  async addMyAbsence(@CurrentUser() u: AuthUser, @Body(zp(AbsenceBody)) body: z.infer<typeof AbsenceBody>) {
    return toAbsence(await this.prisma.absence.create({ data: { ...body, userId: u.id, createdById: u.id } }));
  }

  @Delete('me/absences/:absenceId')
  @HttpCode(204)
  @Doc({ summary: '내 휴가 삭제', status: 204 })
  async deleteMyAbsence(@CurrentUser() u: AuthUser, @Param('absenceId') id: string) {
    const r = await this.prisma.absence.deleteMany({ where: { id, userId: u.id } });
    if (!r.count) throw Errors.notFound('휴가');
  }

  @Get('users/:userId/absences')
  @Doc({ summary: '사용자 휴가 목록 (워크스페이스 admin)', permission: 'workspace admin', response: S.AbsenceList })
  async userAbsences(@CurrentUser() u: AuthUser, @Param('userId') userId: string) {
    requireWorkspaceAdmin(u);
    await this.assertSameWorkspace(u, userId);
    return this.listAbsences(userId);
  }

  @Post('users/:userId/absences')
  @Doc({ summary: '사용자 휴가 등록 (워크스페이스 admin)', permission: 'workspace admin', body: AbsenceBody, response: S.Absence, status: 201 })
  async addUserAbsence(@CurrentUser() u: AuthUser, @Param('userId') userId: string, @Body(zp(AbsenceBody)) body: z.infer<typeof AbsenceBody>) {
    requireWorkspaceAdmin(u);
    await this.assertSameWorkspace(u, userId);
    return toAbsence(await this.prisma.absence.create({ data: { ...body, userId, createdById: u.id } }));
  }

  @Delete('users/:userId/absences/:absenceId')
  @HttpCode(204)
  @Doc({ summary: '사용자 휴가 삭제 (워크스페이스 admin)', permission: 'workspace admin', status: 204 })
  async deleteUserAbsence(@CurrentUser() u: AuthUser, @Param('userId') userId: string, @Param('absenceId') id: string) {
    requireWorkspaceAdmin(u);
    await this.assertSameWorkspace(u, userId);
    const r = await this.prisma.absence.deleteMany({ where: { id, userId } });
    if (!r.count) throw Errors.notFound('휴가');
  }

  private async listAbsences(userId: string) {
    const rows = await this.prisma.absence.findMany({ where: { userId }, orderBy: { startDate: 'asc' } });
    return { items: rows.map(toAbsence) };
  }

  private async assertSameWorkspace(u: AuthUser, userId: string) {
    const t = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!t || t.workspaceId !== u.workspaceId) throw Errors.notFound('사용자');
  }
}
