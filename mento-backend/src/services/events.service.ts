import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';

export interface ProjectEvent {
  projectId: string | null;
  /** task.updated | task.moved | task.created | task.deleted | checklist.updated | member.updated | permissions.updated | notification.created */
  type: string;
  data: unknown;
  /** deliver only to this user (notifications) */
  userId?: string;
}

/** In-process pub/sub feeding the SSE stream (spec §13.4). Single instance in demo mode. */
@Injectable()
export class EventsService {
  readonly stream = new Subject<ProjectEvent>();
  emit(e: ProjectEvent) {
    this.stream.next(e);
  }
}
