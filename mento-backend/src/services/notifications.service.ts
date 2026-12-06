import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { config } from '../config';
import { dateInTz, today, ts } from '../common/dates';
import { delayDaysOf } from '../domain/calc';
import { EventsService } from './events.service';
import { PrismaService } from './prisma.service';

export const toNotification = (n: {
  id: string;
  type: string;
  projectId: string | null;
  taskId: string | null;
  actorId: string | null;
  text: string;
  createdAt: Date;
  readAt: Date | null;
}) => ({
  id: n.id,
  type: n.type,
  projectId: n.projectId,
  taskId: n.taskId,
  actorId: n.actorId,
  text: n.text,
  createdAt: ts(n.createdAt)!,
  readAt: ts(n.readAt),
});

@Injectable()
export class NotificationsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Notifications');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
  ) {}

  async create(n: { userId: string; type: string; text: string; projectId?: string | null; taskId?: string | null; actorId?: string | null; dedupeKey?: string }) {
    try {
      const row = await this.prisma.notification.create({
        data: {
          userId: n.userId,
          type: n.type,
          text: n.text,
          projectId: n.projectId ?? null,
          taskId: n.taskId ?? null,
          actorId: n.actorId ?? null,
          dedupeKey: n.dedupeKey,
        },
      });
      this.events.emit({ projectId: row.projectId, type: 'notification.created', data: toNotification(row), userId: row.userId });
      return row;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null; // deduped
      throw e;
    }
  }

  /** task_delayed / due_today for every open task; one per task per day (decision §17-6). */
  async runDailyJob() {
    const day = today();
    const tasks = await this.prisma.task.findMany({
      where: { status: { not: 'done' }, project: { archivedAt: null } },
      select: { id: true, projectId: true, title: true, assigneeId: true, status: true, endDate: true, expectedEndDate: true },
    });
    let created = 0;
    for (const t of tasks) {
      const delay = delayDaysOf(t, day);
      if (delay > 0) {
        const r = await this.create({
          userId: t.assigneeId,
          type: 'task_delayed',
          projectId: t.projectId,
          taskId: t.id,
          text: `'${t.title}'이(가) ${delay}일 지연됐어요`,
          dedupeKey: `task_delayed:${t.id}:${day}`,
        });
        if (r) created++;
      } else if (t.endDate === day) {
        const r = await this.create({
          userId: t.assigneeId,
          type: 'due_today',
          projectId: t.projectId,
          taskId: t.id,
          text: `'${t.title}' 마감이 오늘이에요`,
          dedupeKey: `due_today:${t.id}:${day}`,
        });
        if (r) created++;
      }
    }
    this.log.log(`daily job for ${day}: ${created} notification(s)`);
  }

  /** Runs once at start, then every day at 09:00 in APP_TZ. */
  onApplicationBootstrap() {
    this.runDailyJob().catch((e) => this.log.error(e));
    this.scheduleNext();
  }

  private scheduleNext() {
    const now = new Date();
    // find the next instant whose local time in APP_TZ is 09:00 (scan minutes-free: hours ahead)
    let next = new Date(Math.ceil(now.getTime() / 3600000) * 3600000);
    for (let i = 0; i < 48; i++) {
      const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: config.tz, hour: '2-digit', hourCycle: 'h23' }).format(next));
      if (hour === 9 && next > now) break;
      next = new Date(next.getTime() + 3600000);
    }
    this.timer = setTimeout(() => {
      this.runDailyJob().catch((e) => this.log.error(e));
      this.scheduleNext();
    }, next.getTime() - now.getTime());
    this.timer.unref();
    this.log.log(`next daily job at ${ts(next)} (${dateInTz(next)})`);
  }

  onModuleDestroy() {
    if (this.timer) clearTimeout(this.timer);
  }
}
