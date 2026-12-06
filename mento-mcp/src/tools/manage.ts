import { z } from 'zod';
import { createProposal, publicView, type BackendOp, type Change } from '../proposals.js';
import { Ctx, LABEL_KO, PRIORITY_KO, ROLE_KO, ToolError } from './common.js';
import type { ToolDef } from './types.js';
import { isOwn, JOB_LABEL, requirePerm } from './write.js';

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ROLE = z.enum(['admin', 'manager', 'member', 'viewer']);
const PALETTE = ['#6366F1', '#10B981', '#F59E0B', '#EC4899', '#0EA5E9', '#8B5CF6', '#F97316', '#14B8A6'];
const colorFor = (name: string) => PALETTE[[...name].reduce((h, ch) => (h * 31 + ch.codePointAt(0)!) >>> 0, 7) % PALETTE.length];

/** Assignee checks shared by update_task (same rules and warnings as create_task). */
async function assigneeOf(c: Ctx, projectId: string, key: string, warnings: string[]) {
  const m = await c.resolveMember(projectId, key);
  if (m.role === 'viewer') throw new ToolError('VALIDATION_ERROR', `${m.user.name} 님은 뷰어라 담당자로 지정할 수 없어요`);
  if (m.isOverloaded) warnings.push(`${m.user.name} 님은 이미 진행 중 작업이 ${m.activeTaskCount}건으로 과부하예요`);
  if (m.status === 'vacation') warnings.push(`${m.user.name} 님은 ${m.vacationUntil}까지 휴가예요`);
  return m;
}

export const manageTools: ToolDef[] = [
  {
    name: 'create_project',
    title: '프로젝트 생성 제안',
    description:
      '새 프로젝트 생성을 제안합니다(확인 후 생성, 워크스페이스 관리자만). 만든 사람은 자동으로 관리자가 됩니다. members의 user는 이름·이메일·userId 모두 됩니다. ' +
      '예: "1/5~2/27로 \'신규 온보딩\' 프로젝트 만들고 박민수는 매니저, 정다온은 멤버로 넣어줘"',
    input: {
      name: z.string().min(1).max(50),
      description: z.string().max(500).optional(),
      startDate: DATE.describe('시작일 YYYY-MM-DD'),
      endDate: DATE.describe('종료일 YYYY-MM-DD'),
      color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional().describe('#RRGGBB (생략하면 자동)'),
      mark: z.string().min(1).max(2).optional().describe('사이드바 아이콘 글자 (생략하면 이름 첫 글자)'),
      members: z.array(z.object({ user: z.string().describe('이름, 이메일 또는 userId'), role: ROLE })).max(50).optional(),
    },
    readOnly: false,
    async run(c, a) {
      const me = await c.me();
      if (me.workspace?.myRole !== 'admin')
        throw new ToolError('PERMISSION_DENIED', '프로젝트는 워크스페이스 관리자만 만들 수 있어요', 403);
      if (a.startDate > a.endDate) throw new ToolError('VALIDATION_ERROR', '종료일이 시작일보다 빨라요');
      const resolved: { userId: string; name: string; email: string; role: string }[] = [];
      for (const m of a.members ?? []) {
        const u = await c.resolveUser(m.user);
        if (u.id === me.user.id) continue; // the creator is always admin
        if (resolved.some((x) => x.userId === u.id)) throw new ToolError('VALIDATION_ERROR', `${u.name} 님이 두 번 들어 있어요`);
        resolved.push({ userId: u.id, name: u.name, email: u.email, role: m.role });
      }
      const body = {
        name: a.name,
        description: a.description ?? '',
        startDate: a.startDate,
        endDate: a.endDate,
        color: (a.color ?? colorFor(a.name)).toUpperCase(),
        ...(a.mark ? { mark: a.mark } : {}),
        members: resolved.map(({ userId, role }) => ({ userId, role })),
      };
      const p = createProposal({
        kind: 'create_project', projectId: null, userId: me.user.id,
        summary: `새 프로젝트 '${a.name}' 생성 (${a.startDate} ~ ${a.endDate}, 멤버 ${resolved.length + 1}명)`,
        changes: [
          { taskId: null, taskTitle: null, field: 'project', from: null, to: { name: body.name, description: body.description, startDate: body.startDate, endDate: body.endDate, color: body.color } },
          { taskId: null, taskTitle: null, field: 'member', from: null, to: { name: me.user.name, role: 'admin', roleLabel: ROLE_KO.admin } },
          ...resolved.map((m) => ({ taskId: null, taskTitle: null, field: 'member', from: null, to: { name: m.name, email: m.email, role: m.role, roleLabel: ROLE_KO[m.role] } })),
        ],
        warnings: [],
        ops: [{ method: 'POST', path: '/projects', body, creates: 'project', label: a.name }],
      });
      return publicView(p);
    },
  },
  {
    name: 'update_task',
    title: 'Task 수정 제안',
    description:
      'Task의 제목·설명·담당자·기간·우선순위·라벨 변경을 제안합니다(확인 후 적용). 바꿀 필드만 넣으세요. 상태 변경은 update_task_status를 쓰세요. ' +
      '예: "로그인 화면 개발 담당자를 정다온으로 바꾸고 마감 12/20으로 미뤄줘"',
    input: {
      taskId: z.string(),
      title: z.string().min(1).max(100).optional(),
      description: z.string().max(5000).optional(),
      assignee: z.string().optional().describe('새 담당자 userId 또는 이름'),
      start: DATE.optional().describe('새 시작일 YYYY-MM-DD'),
      due: DATE.optional().describe('새 종료일 YYYY-MM-DD'),
      priority: z.enum(['high', 'medium', 'low']).optional(),
      label: z.enum(['plan', 'design', 'front', 'back', 'qa']).optional(),
    },
    readOnly: false,
    async run(c, a) {
      const t = await c.api.get(`/tasks/${a.taskId}`);
      const me = await c.me();
      const pid = t.projectId as string;
      const fieldEdit = ['title', 'description', 'assignee', 'priority', 'label'].some((k) => a[k] !== undefined);
      const dateEdit = a.start !== undefined || a.due !== undefined;
      if (!fieldEdit && !dateEdit) throw new ToolError('NO_CHANGE', '바꿀 내용을 하나 이상 알려 주세요');
      if (fieldEdit) await requirePerm(c, pid, isOwn(t, me.user.id) ? 'task.editOwn' : 'task.editAll');
      if (dateEdit) await requirePerm(c, pid, 'project.gantt');

      const warnings: string[] = [];
      const changes: Change[] = [];
      const body: Record<string, unknown> = {};
      const names = await c.names(pid);
      const set = (field: string, key: string, from: unknown, to: unknown, show?: (v: any) => unknown) => {
        if (to === undefined || to === from) return;
        body[key] = to;
        changes.push({ taskId: t.id, taskTitle: t.title, field, from: show ? show(from) : from, to: show ? show(to) : to });
      };
      set('title', 'title', t.title, a.title);
      set('description', 'description', t.description, a.description);
      set('priority', 'priority', t.priority, a.priority, (v) => PRIORITY_KO[v] ?? v);
      set('label', 'label', t.label, a.label, (v) => LABEL_KO[v] ?? v);
      if (a.assignee !== undefined) {
        const m = await assigneeOf(c, pid, a.assignee, warnings);
        set('assignee', 'assigneeId', t.assigneeId, m.userId, (id) => ({ id, name: names.get(id) ?? null }));
        if (!a.label && body.assigneeId && JOB_LABEL[m.user.job] && JOB_LABEL[m.user.job] !== t.label)
          warnings.push(`새 담당자 직무(${m.user.job})와 라벨(${LABEL_KO[t.label] ?? t.label})이 달라요. 라벨도 바꿀지 물어보세요`);
      }
      const start = a.start ?? t.startDate;
      const end = a.due ?? t.endDate;
      if (start > end) throw new ToolError('VALIDATION_ERROR', '종료일이 시작일보다 빨라요');
      set('startDate', 'startDate', t.startDate, a.start);
      set('endDate', 'endDate', t.endDate, a.due);
      if (t.expectedEndDate && body.endDate && t.expectedEndDate <= end) {
        body.expectedEndDate = null;
        changes.push({ taskId: t.id, taskTitle: t.title, field: 'expectedEndDate', from: t.expectedEndDate, to: null });
      }
      if (!changes.length) throw new ToolError('NO_CHANGE', `'${t.title}'은(는) 이미 그 값이에요`);
      if (dateEdit && body.assigneeId === undefined) {
        const m = (await c.members(pid)).find((x) => x.userId === t.assigneeId);
        if (m?.vacationUntil && start <= m.vacationUntil) warnings.push(`담당자 ${m.user.name} 님이 ${m.vacationUntil}까지 휴가예요`);
      }
      const p = createProposal({
        kind: 'update_task', projectId: pid, userId: me.user.id,
        summary: `'${t.title}' 수정: ${[...new Set(changes.map((x) => x.field))].join(', ')}`,
        changes, warnings,
        ops: [{ method: 'PATCH', path: `/tasks/${t.id}`, body }],
      });
      return publicView(p);
    },
  },
  {
    name: 'add_checklist_items',
    title: '체크리스트 항목 추가 제안',
    description: 'Task에 체크리스트 항목들을 추가하는 것을 제안합니다(확인 후 추가). 예: "결제 화면 개발에 \'카드 입력 폼\', \'결제 완료 화면\' 체크리스트 추가해줘"',
    input: {
      taskId: z.string(),
      items: z.array(z.string().min(1).max(200)).min(1).max(50).describe('추가할 항목 문구'),
    },
    readOnly: false,
    async run(c, a) {
      const t = await c.api.get(`/tasks/${a.taskId}`);
      const me = await c.me();
      await requirePerm(c, t.projectId, 'task.checklist');
      if (!isOwn(t, me.user.id)) await requirePerm(c, t.projectId, 'task.editAll');
      const existing = new Set((t.checklist ?? []).map((i: any) => i.text));
      const items: string[] = [...new Set<string>(a.items.map((x: string) => x.trim()))];
      const dup = items.filter((x) => existing.has(x));
      const ops: BackendOp[] = items.map((text) => ({ method: 'POST', path: `/tasks/${t.id}/checklist`, body: { text }, creates: 'checklist_item', label: text }));
      const p = createProposal({
        kind: 'add_checklist_items', projectId: t.projectId, userId: me.user.id,
        summary: `'${t.title}'에 체크리스트 ${items.length}개 추가`,
        changes: [
          ...items.map((text) => ({ taskId: t.id, taskTitle: t.title, field: 'checklist:add', from: null, to: text })),
          { taskId: t.id, taskTitle: t.title, field: 'checklist', from: `${t.checklistDone}/${t.checklistTotal}`, to: `${t.checklistDone}/${t.checklistTotal + items.length}` },
        ],
        warnings: [
          ...(dup.length ? [`이미 같은 항목이 있어요: ${dup.join(', ')}`] : []),
          ...(t.status === 'done' ? ['완료된 Task예요. 항목을 추가하면 진행률이 떨어질 수 있어요'] : []),
        ],
        ops,
      });
      return publicView(p);
    },
  },
  {
    name: 'add_project_member',
    title: '프로젝트 멤버 추가 제안',
    description: '워크스페이스 사용자를 프로젝트 멤버로 추가하는 것을 제안합니다(확인 후 추가). user는 이름·이메일·userId 모두 됩니다. 예: "오세훈을 모바일 앱 리뉴얼에 멤버로 넣어줘"',
    input: { projectId: z.string().optional(), user: z.string(), role: ROLE.default('member') },
    readOnly: false,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      await requirePerm(c, pid, 'member.invite');
      const u = await c.resolveUser(a.user);
      const already = (await c.members(pid)).find((m) => m.userId === u.id);
      if (already) throw new ToolError('ALREADY_MEMBER', `${u.name} 님은 이미 이 프로젝트의 ${ROLE_KO[already.role] ?? already.role}예요`, 409);
      const me = await c.me();
      const role = a.role ?? 'member';
      const p = createProposal({
        kind: 'add_project_member', projectId: pid, userId: me.user.id,
        summary: `${u.name} 님을 ${ROLE_KO[role]}(으)로 프로젝트에 추가`,
        changes: [{ taskId: null, taskTitle: null, field: 'member', from: null, to: { userId: u.id, name: u.name, email: u.email, role, roleLabel: ROLE_KO[role] } }],
        warnings: role === 'admin' ? ['관리자 권한은 프로젝트 관리자만 줄 수 있어요'] : [],
        ops: [{ method: 'POST', path: `/projects/${pid}/members`, body: { userId: u.id, role }, creates: 'member', label: u.name }],
      });
      return publicView(p);
    },
  },
];
