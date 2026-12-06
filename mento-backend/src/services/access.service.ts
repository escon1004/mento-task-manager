import { Injectable } from '@nestjs/common';
import type { Project, Task, TaskParticipant } from '@prisma/client';
import type { AuthUser } from '../common/auth';
import type { Role } from '../common/enums';
import { Errors } from '../common/errors';
import { DEFAULT_MATRIX, PERMISSION_IDS, type Permission } from '../common/permissions';
import { PrismaService } from './prisma.service';

export interface ProjectCtx {
  project: Project;
  role: Role;
  perms: Set<Permission>;
  user: AuthUser;
}

/**
 * Project RBAC (spec §0.5): not a member → 404 (hide existence); member without the permission → 403 + details.permission.
 * Agent/MCP calls carry the user's own token, so they go through exactly the same checks.
 */
@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  async matrix(projectId: string): Promise<Record<Permission, Record<Role, boolean>>> {
    const rows = await this.prisma.rolePermission.findMany({ where: { projectId } });
    const m = structuredClone(DEFAULT_MATRIX);
    for (const r of rows) {
      if ((PERMISSION_IDS as string[]).includes(r.permission) && r.role in m[r.permission as Permission]) {
        m[r.permission as Permission][r.role as Role] = r.allowed;
      }
    }
    for (const k of PERMISSION_IDS) m[k].admin = true; // admin is locked
    return m;
  }

  async permsOf(projectId: string, role: Role): Promise<Set<Permission>> {
    if (role === 'admin') return new Set(PERMISSION_IDS);
    const m = await this.matrix(projectId);
    return new Set(PERMISSION_IDS.filter((k) => m[k][role]));
  }

  /** Membership check only (any role). */
  async project(user: AuthUser, projectId: string): Promise<ProjectCtx> {
    const member = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: user.id } },
      include: { project: true },
    });
    if (!member || member.project.workspaceId !== user.workspaceId) throw Errors.notFound('프로젝트');
    const role = member.role as Role;
    return { project: member.project, role, perms: await this.permsOf(projectId, role), user };
  }

  async require(user: AuthUser, projectId: string, perm: Permission): Promise<ProjectCtx> {
    const ctx = await this.project(user, projectId);
    this.check(ctx, perm);
    return ctx;
  }

  check(ctx: ProjectCtx, perm: Permission) {
    if (!ctx.perms.has(perm)) throw Errors.forbidden(perm);
  }

  /** Loads a task and checks membership of its project (404 for both "no task" and "not a member"). */
  async task(user: AuthUser, taskId: string): Promise<{ task: Task & { participants: TaskParticipant[] }; ctx: ProjectCtx }> {
    const task = await this.prisma.task.findUnique({ where: { id: taskId }, include: { participants: true } });
    if (!task) throw Errors.notFound('Task');
    const ctx = await this.project(user, task.projectId).catch(() => {
      throw Errors.notFound('Task');
    });
    return { task, ctx };
  }

  isOwn(task: { assigneeId: string; participants: { userId: string }[] }, userId: string) {
    return task.assigneeId === userId || task.participants.some((p) => p.userId === userId);
  }

  /** Spec §6.4: own task (assignee/participant) → task.editOwn, otherwise task.editAll. editAll always suffices. */
  checkTaskEdit(ctx: ProjectCtx, task: { assigneeId: string; participants: { userId: string }[] }) {
    if (ctx.perms.has('task.editAll')) return;
    if (this.isOwn(task, ctx.user.id)) return this.check(ctx, 'task.editOwn');
    throw Errors.forbidden('task.editAll');
  }

  /** Spec §7: own → task.checklist; otherwise task.checklist AND task.editAll. */
  checkChecklistEdit(ctx: ProjectCtx, task: { assigneeId: string; participants: { userId: string }[] }) {
    this.check(ctx, 'task.checklist');
    if (!this.isOwn(task, ctx.user.id)) this.check(ctx, 'task.editAll');
  }

  /** Assignee must be an active (non-viewer) member of the project. */
  async assertAssignable(projectId: string, userId: string, field = 'assigneeId') {
    const m = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } } });
    if (!m || m.role === 'viewer') throw Errors.validation('프로젝트 멤버(뷰어 제외)만 담당자로 지정할 수 있어요', [{ field, reason: 'NOT_ASSIGNABLE' }]);
  }

  async assertMembers(projectId: string, userIds: string[], field: string) {
    if (!userIds.length) return;
    const rows = await this.prisma.projectMember.findMany({ where: { projectId, userId: { in: userIds } } });
    if (rows.length !== new Set(userIds).size) throw Errors.validation('프로젝트 멤버만 지정할 수 있어요', [{ field, reason: 'NOT_MEMBER' }]);
  }
}
