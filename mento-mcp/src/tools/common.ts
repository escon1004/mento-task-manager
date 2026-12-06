import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Backend, BackendError, type RequestContext } from '../backend.js';
import { config } from '../config.js';
import { diffDays, today } from '../dates.js';

export const STATUS_KO: Record<string, string> = { todo: '할 일', progress: '진행중', review: '검토', done: '완료' };
export const ROLE_KO: Record<string, string> = { admin: '관리자', manager: '매니저', member: '멤버', viewer: '뷰어' };
export const LABEL_KO: Record<string, string> = { plan: '기획', design: '디자인', front: '프론트', back: '백엔드', qa: 'QA' };
export const PRIORITY_KO: Record<string, string> = { high: '높음', medium: '보통', low: '낮음' };

/** A tool-level failure the model should explain to the user (Korean message). */
export class ToolError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

export function ok(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data as Record<string, unknown> };
}

export function fail(e: unknown): CallToolResult {
  let error: { code: string; message: string; status: number; details?: unknown };
  if (e instanceof BackendError) error = { code: e.code, message: e.message, status: e.status, details: e.details ?? undefined };
  else if (e instanceof ToolError) error = { code: e.code, message: e.message, status: e.status };
  else {
    console.error('[mcp] unexpected tool error', e);
    error = { code: 'INTERNAL', message: '도구 실행 중 오류가 발생했어요', status: 500 };
  }
  return {
    isError: true,
    content: [{ type: 'text', text: `[${error.code}] ${error.message}` }],
    structuredContent: { error },
  };
}

/** Per-call helper bundle: backend client, resolved project, name lookups. */
export class Ctx {
  readonly api: Backend;
  private memberCache = new Map<string, Promise<any[]>>();
  private meCache: Promise<any> | null = null;

  constructor(public req: RequestContext) {
    this.api = new Backend(req);
  }

  projectId(input?: string | null): string {
    const pid = input || this.req.projectId;
    if (!pid) throw new ToolError('PROJECT_REQUIRED', '어느 프로젝트인지 알 수 없어요. list_projects로 프로젝트를 찾아 projectId를 넣어 주세요');
    return pid;
  }

  me(): Promise<{ user: { id: string; name: string }; workspace: any }> {
    return (this.meCache ??= this.api.get('/me'));
  }

  members(projectId: string): Promise<any[]> {
    let p = this.memberCache.get(projectId);
    if (!p) {
      p = this.api.get(`/projects/${projectId}/members`).then((r) => r.items as any[]);
      this.memberCache.set(projectId, p);
    }
    return p;
  }

  async names(projectId: string): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const m of await this.members(projectId)) if (m.userId && m.user) map.set(m.userId, m.user.name);
    return map;
  }

  /** Accepts a user id or a (partial) name; returns the matching project member. */
  async resolveMember(projectId: string, idOrName: string) {
    const list = (await this.members(projectId)).filter((m) => m.userId);
    const key = idOrName.trim().replace(/\s*(님|씨)$/, '');
    const exact = list.find((m) => m.userId === key || m.user?.name === key || m.email === key);
    if (exact) return exact;
    const partial = list.filter((m) => m.user?.name?.includes(key));
    if (partial.length === 1) return partial[0];
    if (partial.length > 1)
      throw new ToolError('AMBIGUOUS_MEMBER', `'${idOrName}'에 해당하는 팀원이 여러 명이에요: ${partial.map((m) => m.user.name).join(', ')}`);
    throw new ToolError('MEMBER_NOT_FOUND', `이 프로젝트에서 '${idOrName}' 팀원을 찾을 수 없어요`, 404);
  }

  private usersCache: Promise<any[]> | null = null;

  /** Workspace users (GET /users): id, name, email, job. */
  workspaceUsers(): Promise<any[]> {
    return (this.usersCache ??= this.api.get('/users').then((r) => r.items as any[]));
  }

  /** Accepts a user id, email or (partial) name; returns a workspace user. */
  async resolveUser(key: string) {
    const list = await this.workspaceUsers();
    const k = key.trim().replace(/\s*(님|씨)$/, '');
    const exact = list.find((u) => u.id === k || u.email?.toLowerCase() === k.toLowerCase() || u.name === k);
    if (exact) return exact;
    const partial = list.filter((u) => u.name?.includes(k));
    if (partial.length === 1) return partial[0];
    if (partial.length > 1) throw new ToolError('AMBIGUOUS_USER', `'${key}'에 해당하는 사용자가 여러 명이에요: ${partial.map((u) => `${u.name}(${u.email})`).join(', ')}`);
    throw new ToolError('USER_NOT_FOUND', `워크스페이스에서 '${key}' 사용자를 찾을 수 없어요`, 404);
  }

  async permissions(projectId: string): Promise<{ role: string; permissions: string[] }> {
    return this.api.get(`/projects/${projectId}/me/permissions`);
  }
}

export const ref = (id: string | null | undefined, names: Map<string, string>) =>
  id ? { id, name: names.get(id) ?? null } : null;

/** D-day badge as shown on cards: D+n when delayed, D-n / D-day before the due date. */
export function badge(t: { status: string; delayDays: number; endDate: string; expectedEndDate?: string | null }) {
  if (t.status === 'done') return null;
  if (t.delayDays > 0) return `D+${t.delayDays}`;
  const n = diffDays(today(), t.expectedEndDate ?? t.endDate);
  return n === 0 ? 'D-day' : n > 0 ? `D-${n}` : `D+${-n}`;
}

/** Task summary for tool output: ids with names, YYYY-MM-DD dates, backend-computed numbers. */
export function taskOut(t: any, names: Map<string, string>) {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    statusLabel: STATUS_KO[t.status] ?? t.status,
    label: t.label,
    priority: t.priority,
    assignee: ref(t.assigneeId, names),
    participants: (t.participantIds ?? []).map((id: string) => ref(id, names)),
    startDate: t.startDate,
    endDate: t.endDate,
    expectedEndDate: t.expectedEndDate ?? null,
    progress: t.progress,
    checklist: `${t.checklistDone}/${t.checklistTotal}`,
    delayDays: t.delayDays,
    isDelayed: t.isDelayed,
    badge: badge(t),
    dependsOn: t.dependsOn ?? [],
  };
}

export const clampLimit = (n?: number) => Math.min(Math.max(1, n ?? config.defaultLimit), config.maxLimit);

/** Client-side page over a full list (for endpoints that return everything). */
export function page<T>(items: T[], limit?: number, cursor?: string | null) {
  const l = clampLimit(limit);
  const offset = Number(cursor ?? 0) || 0;
  return { items: items.slice(offset, offset + l), total: items.length, nextCursor: offset + l < items.length ? String(offset + l) : null };
}
