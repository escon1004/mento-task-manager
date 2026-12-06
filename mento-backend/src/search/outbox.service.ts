import { Injectable } from '@nestjs/common';
import { PrismaService } from '../services/prisma.service';

export type OutboxKind = 'task' | 'comment' | 'memory';

/**
 * Search outbox: every data change that affects the index records a row here right next to the write;
 * SearchWorker drains it into Qdrant every 3 seconds. Rows are cheap and idempotent (the worker dedupes).
 */
@Injectable()
export class OutboxService {
  constructor(private readonly prisma: PrismaService) {}

  async enqueue(kind: OutboxKind, refId: string, op: 'upsert' | 'delete' = 'upsert', taskId?: string | null) {
    await this.prisma.searchOutbox.create({ data: { kind, refId, op, taskId: taskId ?? null } });
  }

  task(taskId: string, op: 'upsert' | 'delete' = 'upsert') {
    return this.enqueue('task', taskId, op, taskId);
  }
}
