import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../common/auth';
import { toActivity } from '../domain/serializers';
import { PrismaService } from './prisma.service';

/** Display name of the actor in activity sentences: "김하늘 님" or "Agent(김하늘 요청)". */
export const actorLabel = (u: AuthUser | null) => (!u ? '시스템' : u.via === 'agent' ? `Agent(${u.name} 요청)` : `${u.name} 님`);

@Injectable()
export class ActivityService {
  constructor(private readonly prisma: PrismaService) {}

  async log(a: {
    projectId: string;
    taskId?: string | null;
    type: string;
    actor: AuthUser | null;
    text: string;
    payload?: unknown;
    commentBody?: string;
    mentions?: string[];
  }) {
    const row = await this.prisma.activity.create({
      data: {
        projectId: a.projectId,
        taskId: a.taskId ?? null,
        type: a.type,
        actorId: a.actor?.id ?? null,
        actorKind: a.actor?.via === 'agent' ? 'agent' : 'user',
        text: a.text,
        commentBody: a.commentBody,
        payload: a.payload === undefined ? null : JSON.stringify(a.payload),
        mentions: a.mentions?.length ? { create: [...new Set(a.mentions)].map((userId) => ({ userId })) } : undefined,
      },
      include: { mentions: true },
    });
    return toActivity(row);
  }
}
