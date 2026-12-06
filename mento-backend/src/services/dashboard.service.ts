import { Injectable } from '@nestjs/common';
import { addDays, diffDays, mondayOf, today, weekLabel } from '../common/dates';
import { ROLE_RANK, type Role } from '../common/enums';
import { config } from '../config';
import { currentWeekStart, isOverloaded } from '../domain/calc';
import { toMilestone, type TaskDto } from '../domain/serializers';
import { PrismaService } from './prisma.service';
import { TaskQueryService } from './task-query.service';

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tasks: TaskQueryService,
  ) {}

  stats(tasks: TaskDto[], weekStart: string, day: string) {
    const weekEnd = addDays(weekStart, 6);
    const count = (s: string) => tasks.filter((t) => t.status === s).length;
    const total = tasks.length;
    const done = count('done');
    const progress = count('progress');
    const open = tasks.filter((t) => t.status !== 'done');
    const dueThisWeek = open.filter((t) => t.endDate >= weekStart && t.endDate <= weekEnd);
    return {
      total,
      done,
      progress,
      review: count('review'),
      todo: total - done - progress,
      donePercent: total ? Math.round((done / total) * 100) : 0,
      dueThisWeek: dueThisWeek.length,
      dueToday: dueThisWeek.filter((t) => t.endDate === day).length,
      delayed: tasks.filter((t) => t.isDelayed).length,
    };
  }

  /**
   * "마감 임박": progress/review tasks that are delayed or due within 3 days (architecture doc 계산 규칙),
   * sorted progress first → not delayed first → larger delay → earlier endDate (spec §5.1).
   */
  upcoming(tasks: TaskDto[], day: string, n = 4) {
    const horizon = addDays(day, 3);
    return tasks
      .filter((t) => (t.status === 'progress' || t.status === 'review') && (t.isDelayed || t.endDate <= horizon))
      .sort(
        (a, b) =>
          (a.status === 'progress' ? 0 : 1) - (b.status === 'progress' ? 0 : 1) ||
          Number(a.isDelayed) - Number(b.isDelayed) ||
          b.delayDays - a.delayDays ||
          a.endDate.localeCompare(b.endDate),
      )
      .slice(0, n);
  }

  async dashboard(projectId: string, weekStartArg?: string) {
    const day = today();
    const weekStart = weekStartArg ?? currentWeekStart(day);
    const weekEnd = addDays(weekStart, 6);
    const tasks = await this.tasks.all(projectId);

    const members = await this.prisma.projectMember.findMany({
      where: { projectId, role: { not: 'viewer' } },
      include: { user: true },
      orderBy: { joinedAt: 'asc' },
    });
    // checklist items due this week, per assignee
    const items = await this.prisma.checklistItem.findMany({
      where: { task: { projectId }, dueDate: { gte: weekStart, lte: weekEnd } },
      select: { assigneeId: true, done: true },
    });
    const memberProgress = members.map((m) => {
      const mine = items.filter((i) => i.assigneeId === m.userId);
      const done = mine.filter((i) => i.done).length;
      return {
        userId: m.userId,
        name: m.user.name,
        job: m.user.job,
        color: m.user.color,
        progress: mine.length ? Math.round((done / mine.length) * 100) : 0,
      };
    });

    return {
      period: { weekStart, weekEnd, label: weekLabel(weekStart) },
      stats: this.stats(tasks, weekStart, day),
      memberProgress,
      upcomingTasks: this.upcoming(tasks, day),
    };
  }

  /** Compact project state for the Agent (MCP get_project_summary). `project` is added by the controller. */
  async overview(projectId: string) {
    const day = today();
    const base = await this.dashboard(projectId);
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const tasks = await this.tasks.all(projectId);
    const milestones = await this.prisma.milestone.findMany({ where: { projectId }, orderBy: { date: 'asc' } });
    const members = await this.prisma.projectMember.findMany({ where: { projectId }, include: { user: { include: { absences: true } } } });
    const notDone = tasks.filter((t) => t.status !== 'done');
    const delayed = notDone.filter((t) => t.isDelayed).sort((a, b) => b.delayDays - a.delayDays);
    const dueSoon = notDone
      .filter((t) => !t.isDelayed && diffDays(day, t.endDate) >= 0 && diffDays(day, t.endDate) <= 3)
      .sort((a, b) => a.endDate.localeCompare(b.endDate));
    const overloaded = members
      .map((m) => ({ userId: m.userId, name: m.user.name, role: m.role as Role, activeTaskCount: notDone.filter((t) => t.assigneeId === m.userId).length }))
      .filter((m) => isOverloaded(m.activeTaskCount))
      .sort((a, b) => b.activeTaskCount - a.activeTaskCount || ROLE_RANK[a.role] - ROLE_RANK[b.role])
      .map(({ role: _r, ...m }) => m);
    const onVacation = members
      .map((m) => {
        const cur = m.user.absences.filter((a) => a.startDate <= day && a.endDate >= day).sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
        return cur ? { userId: m.userId, name: m.user.name, vacationUntil: cur.endDate } : null;
      })
      .filter((x): x is { userId: string; name: string; vacationUntil: string } => !!x);
    const span = diffDays(project.startDate, project.endDate);
    const count = (s: string) => tasks.filter((t) => t.status === s).length;
    return {
      period: {
        startDate: project.startDate,
        endDate: project.endDate,
        elapsedPercent: span > 0 ? Math.min(100, Math.max(0, Math.round((diffDays(project.startDate, day) / span) * 100))) : 0,
        daysLeft: diffDays(day, project.endDate),
      },
      progress: tasks.length ? Math.round(tasks.reduce((s, t) => s + t.progress, 0) / tasks.length) : 0,
      counts: { total: tasks.length, todo: count('todo'), progress: count('progress'), review: count('review'), done: count('done') },
      delayedCount: delayed.length,
      dueSoonCount: dueSoon.length,
      delayedTasks: delayed.slice(0, 5),
      dueSoonTasks: dueSoon.slice(0, 5),
      milestones: milestones.map((m) => ({ ...toMilestone(m), daysLeft: diffDays(day, m.date) })),
      overloadedMembers: overloaded,
      onVacation,
      overloadThreshold: config.overloadThreshold,
      today: day,
      week: base.period,
      stats: base.stats,
      upcomingTasks: base.upcomingTasks,
    };
  }

  /** Weekly progress for the last n weeks (MCP get_progress_trend): checklist items done, tasks moved to done, cumulative %. */
  async progressTrend(projectId: string, weeks: number) {
    const items = await this.prisma.checklistItem.findMany({ where: { task: { projectId } }, select: { doneAt: true, done: true } });
    const doneActs = await this.prisma.activity.findMany({ where: { projectId, type: 'status_changed' }, select: { createdAt: true, payload: true } });
    const kst = (d: Date) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
    const doneDays = items.filter((c) => c.done && c.doneAt).map((c) => kst(c.doneAt!));
    const taskDoneDays = doneActs
      .filter((a) => {
        try {
          return (JSON.parse(a.payload ?? '{}') as { to?: string }).to === 'done';
        } catch {
          return false;
        }
      })
      .map((a) => kst(a.createdAt));
    const thisWeek = mondayOf(today());
    const out = [];
    for (let i = weeks - 1; i >= 0; i--) {
      const ws = addDays(thisWeek, -7 * i);
      const we = addDays(ws, 6);
      const inWeek = (d: string) => d >= ws && d <= we;
      out.push({
        weekStart: ws,
        weekEnd: we,
        doneChecklistItems: doneDays.filter(inWeek).length,
        doneTasks: taskDoneDays.filter(inWeek).length,
        progressPercent: items.length ? Math.round((doneDays.filter((d) => d <= we).length / items.length) * 100) : 0,
      });
    }
    return { weeks: out };
  }
}
