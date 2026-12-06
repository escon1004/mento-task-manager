/**
 * Demo seed: the 5 mockup projects, 12 workspace users (6 in 모바일 앱 리뉴얼 + invite), tasks/checklists/milestones
 * matching ui-layout/screens (today = 2026-12-06).
 *
 * Demo login: any seeded email (e.g. haneul@example.com = 김하늘, workspace admin) with password  mento1234
 * (or SEED_PASSWORD from the env file, if set)
 *
 * WARNING: wipes every table first. Run with `npm run db:seed` (or `npm run demo:reset`).
 */
import { PrismaClient } from '@prisma/client';
import { hash } from '@node-rs/argon2';
import * as dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import * as mock from './seed-mock';
import { taskComments, taskDescriptions } from './seed-search';

const root = resolve(__dirname, '..');
dotenv.config({ path: resolve(root, process.env.ENV_FILE ?? (existsSync(resolve(root, '.env')) ? '.env' : '.env.demo')), quiet: true } as dotenv.DotenvConfigOptions);

// Deployments set SEED_PASSWORD so the seeded accounts don't use the public demo password. Empty = default.
const SEED_PASSWORD_FROM_ENV = !!process.env.SEED_PASSWORD;
export const SEED_PASSWORD = process.env.SEED_PASSWORD || 'mento1234';
const prisma = new PrismaClient();

const ROLES = ['admin', 'manager', 'member', 'viewer'] as const;
const groupOf = (label: string) => (label === 'front' || label === 'back' ? 'dev' : label);
const kst = (date: string, hh = 9) => new Date(`${date}T${String(hh).padStart(2, '0')}:00:00+09:00`);
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

/** mock id → uuid */
const ids = new Map<string, string>();
const idOf = (k: string) => {
  if (!ids.has(k)) ids.set(k, randomUUID());
  return ids.get(k)!;
};

// ---------------------------------------------------------------- p1 fillers
// The mockup dashboard shows 48 tasks (21 done · 17 progress · 4 review · 6 todo) but only ~10 cards are in the
// current week. Fillers fill the rest: done ones end before this week, open ones start after the team-schedule
// week (12.07–12.11) so the kanban/gantt week views and the schedule table stay as in the mockups.
const WEEK_START = '2026-11-30';
const WEEK_END = '2026-12-06';

interface Filler {
  title: string;
  label: 'plan' | 'design' | 'front' | 'back' | 'qa';
  status: 'todo' | 'progress' | 'review' | 'done';
  assignee: string;
  start: string;
  end: string;
  items: [string, boolean, string][]; // text, done, due
}

const doneTitles: [string, Filler['label'], string][] = [
  ['킥오프 미팅 정리', 'plan', 'u1'], ['경쟁 앱 분석', 'plan', 'u1'], ['사용자 설문 설계', 'plan', 'u1'], ['정보 구조(IA) 설계', 'plan', 'u1'],
  ['와이어프레임', 'design', 'u4'], ['무드보드', 'design', 'u4'], ['아이콘 리서치', 'design', 'u4'], ['프로토타입 v1', 'design', 'u4'],
  ['개발 환경 세팅', 'back', 'u2'], ['CI 파이프라인', 'back', 'u2'], ['인증 서버 조사', 'back', 'u2'], ['로깅 표준 정리', 'back', 'u2'],
  ['프론트 프로젝트 구조', 'front', 'u3'], ['라우팅 설계', 'front', 'u3'], ['상태 관리 선정', 'front', 'u3'], ['공통 컴포넌트 초안', 'front', 'u3'],
  ['테스트 전략 수립', 'qa', 'u5'], ['테스트 기기 목록', 'qa', 'u5'], ['버그 트래커 설정', 'qa', 'u5'],
];
const progressTitles: [string, Filler['label'], string][] = [
  ['결제 화면 설계', 'plan', 'u1'], ['릴리즈 노트 준비', 'plan', 'u1'], ['앱스토어 등록 자료', 'plan', 'u1'],
  ['푸시 알림 템플릿', 'back', 'u2'], ['사용자 통계 API', 'back', 'u2'], ['결제 웹훅 처리', 'back', 'u2'], ['관리자 API', 'back', 'u2'],
  ['마이페이지 화면', 'front', 'u3'], ['설정 화면', 'front', 'u3'],
  ['다크 모드 팔레트', 'design', 'u4'], ['결제 화면 디자인', 'design', 'u4'], ['마이크로 인터랙션', 'design', 'u4'],
  ['성능 테스트 계획', 'qa', 'u5'], ['접근성 점검', 'qa', 'u5'],
];
const reviewTitles: [string, Filler['label'], string][] = [['회원가입 화면', 'front', 'u3'], ['약관 화면 디자인', 'design', 'u4']];

function buildFillers(): Filler[] {
  const out: Filler[] = [];
  doneTitles.forEach(([title, label, assignee], i) => {
    const start = addDays('2026-10-05', i * 2);
    const end = addDays(start, 4 + (i % 3));
    out.push({ title, label, status: 'done', assignee, start, end, items: [[`${title} 초안`, true, addDays(start, 1)], [`${title} 리뷰`, true, addDays(start, 3)], [`${title} 확정`, true, end]] });
  });
  progressTitles.forEach(([title, label, assignee], i) => {
    const start = addDays('2026-12-14', i % 5);
    const end = addDays(start, 10 + (i % 4) * 3);
    out.push({ title, label, status: 'progress', assignee, start, end, items: [[`${title} 1차`, i % 2 === 0, addDays(start, 3)], [`${title} 2차`, false, addDays(start, 7)]] });
  });
  reviewTitles.forEach(([title, label, assignee], i) => {
    const start = addDays('2026-12-14', i);
    out.push({ title, label, status: 'review', assignee, start, end: addDays(start, 6), items: [[`${title} 구현`, true, addDays(start, 3)], [`${title} 리뷰 반영`, true, addDays(start, 5)]] });
  });
  out.push({ title: '앱 아이콘 교체', label: 'design', status: 'todo', assignee: 'u4', start: '2026-12-04', end: WEEK_END, items: [['아이콘 시안 확정', false, WEEK_END]] });
  out.push({ title: '스토어 스크린샷 제작', label: 'design', status: 'todo', assignee: 'u4', start: '2026-12-21', end: '2026-12-28', items: [['스크린샷 5종', false, '2026-12-28']] });
  return out;
}

/** Add checklist items due this week to hit the mockup's member progress (72/38/64/88/51). */
function padMemberProgress(p1Tasks: typeof mock.tasks, fillers: Filler[]) {
  const target: Record<string, number> = { u1: 72, u2: 38, u3: 64, u4: 88, u5: 51 };
  const inWeek = (d: string) => d >= WEEK_START && d <= WEEK_END;
  const allItems = [...p1Tasks.flatMap((t) => t.checklist.map((c) => ({ a: c.assigneeId, done: c.done, due: c.due }))), ...fillers.flatMap((f) => f.items.map(([, done, due]) => ({ a: f.assignee, done, due })))];
  for (const [u, pct] of Object.entries(target)) {
    const mine = allItems.filter((i) => i.a === u && inWeek(i.due));
    const d = mine.filter((i) => i.done).length;
    const n = mine.length;
    let best: [number, number] | null = null;
    for (let s = 0; s <= 40 && !best; s++)
      for (let a = 0; a <= s; a++) {
        const b = s - a;
        if (n + a + b > 0 && Math.round(((d + a) / (n + a + b)) * 100) === pct) {
          best = [a, b];
          break;
        }
      }
    if (!best) continue;
    const host = fillers.filter((f) => f.assignee === u && f.status === 'progress');
    const [a, b] = best;
    for (let i = 0; i < a + b; i++) {
      const f = host[i % host.length];
      f.items.push([`${f.title} 사전 준비 ${i + 1}`, i < a, addDays(WEEK_START, 1 + (i % 5))]);
    }
  }
}

async function main() {
  console.log(`seeding ${process.env.DATABASE_URL}`);
  // wipe (children first)
  await prisma.$transaction([
    prisma.searchOutbox.deleteMany(), prisma.searchIndexState.deleteMany(), prisma.searchConfig.deleteMany(),
    prisma.agentMemory.deleteMany(), prisma.agentToolLog.deleteMany(),
    prisma.agentAction.deleteMany(), prisma.agentMessageTask.deleteMany(), prisma.agentMessage.deleteMany(), prisma.agentConversation.deleteMany(),
    prisma.activityMention.deleteMany(), prisma.activity.deleteMany(), prisma.checklistItem.deleteMany(),
    prisma.taskDependency.deleteMany(), prisma.taskParticipant.deleteMany(), prisma.task.deleteMany(),
    prisma.milestone.deleteMany(), prisma.rolePermission.deleteMany(), prisma.invitation.deleteMany(),
    prisma.projectMember.deleteMany(), prisma.project.deleteMany(), prisma.notification.deleteMany(),
    prisma.absence.deleteMany(), prisma.refreshToken.deleteMany(), prisma.accessRequest.deleteMany(),
    prisma.reindexJob.deleteMany(), prisma.llmConfig.deleteMany(), prisma.user.deleteMany(), prisma.workspace.deleteMany(),
  ]);

  const ws = await prisma.workspace.create({ data: { name: 'Mento' } });
  const passwordHash = await hash(SEED_PASSWORD);

  for (const u of mock.users) {
    await prisma.user.create({
      data: {
        id: idOf(u.id),
        workspaceId: ws.id,
        email: u.email,
        name: u.name,
        job: u.job,
        color: u.color,
        passwordHash,
        workspaceRole: u.id === 'u1' ? 'admin' : 'member',
        searchText: `${u.name} ${u.email}`.toLowerCase(),
        createdAt: kst('2026-09-01'),
      },
    });
  }

  const now = Date.now();
  for (const p of mock.projects) {
    await prisma.project.create({
      data: {
        id: idOf(p.id),
        workspaceId: ws.id,
        name: p.name,
        mark: p.mark,
        description: p.description ?? '',
        color: p.color,
        startDate: p.start,
        endDate: p.end,
        searchText: `${p.name} ${p.description ?? ''}`.toLowerCase(),
        createdById: idOf('u1'),
        createdAt: kst(addDays(p.start, -1), 10),
        permissionsUpdatedAt: kst('2026-12-01', 10),
        permissionsUpdatedById: idOf('u1'),
        rolePermissions: {
          create: Object.entries(mock.defaultPermissions).flatMap(([perm, row]) => ROLES.map((role) => ({ role, permission: perm, allowed: row[role] }))),
        },
      },
    });
  }

  // memberships in mock order (dashboard lists members in join order)
  let order = 0;
  for (const m of mock.members) {
    if (!m.userId) {
      await prisma.invitation.create({
        data: { projectId: idOf(m.projectId), email: m.email, role: m.role, token: randomUUID().replace(/-/g, ''), invitedById: idOf('u1'), invitedAt: kst(m.status.kind === 'invited' ? m.status.sentAt : '2026-12-05', 15) },
      });
      continue;
    }
    const p = mock.projects.find((x) => x.id === m.projectId)!;
    const opened = m.userId === 'u1' && p.lastOpenedAt ? new Date(now - (10 - p.lastOpenedAt) * 3600_000) : null;
    await prisma.projectMember.create({
      data: { projectId: idOf(m.projectId), userId: idOf(m.userId), role: m.role, lastOpenedAt: opened, joinedAt: new Date(kst(p.start).getTime() + order++ * 60_000) },
    });
  }

  // 이지은 vacation until 12.08 (members list "휴가 ~12.08", schedule Mon/Tue)
  await prisma.absence.create({ data: { userId: idOf('u5'), startDate: '2026-12-04', endDate: '2026-12-08', note: '연차', createdById: idOf('u5') } });

  // tasks
  const p1Tasks = mock.tasks.filter((t) => t.projectId === 'p1');
  const fillers = buildFillers();
  padMemberProgress(p1Tasks, fillers);

  let idx = 0;
  for (const t of mock.tasks) {
    idx++;
    await prisma.task.create({
      data: {
        id: idOf(t.id),
        projectId: idOf(t.projectId),
        title: t.title,
        label: t.label,
        group: t.group ?? groupOf(t.label),
        status: t.status,
        priority: t.priority,
        assigneeId: idOf(t.assigneeId),
        startDate: t.start,
        endDate: t.end,
        expectedEndDate: t.delayedEnd ?? null,
        boardOrder: (t.boardOrder ?? 10 + idx) * 1024,
        description: taskDescriptions[t.id] ?? '',
        searchText: `${t.title} ${taskDescriptions[t.id] ?? ''}`.toLowerCase(),
        createdById: idOf('u1'),
        createdAt: kst(addDays(t.start, -2), 10),
        participants: { create: t.participantIds.map((u) => ({ userId: idOf(u) })) },
        checklist: {
          create: t.checklist.map((c, i) => ({
            text: c.text,
            done: c.done,
            dueDate: c.due,
            assigneeId: idOf(c.assigneeId),
            order: i + 1,
            doneAt: c.done ? kst(c.due, 17) : null,
            doneById: c.done ? idOf(c.assigneeId) : null,
          })),
        },
      },
    });
  }
  for (const t of mock.tasks) {
    for (const dep of t.dependsOn ?? []) await prisma.taskDependency.create({ data: { taskId: idOf(t.id), dependsOnId: idOf(dep) } });
  }

  const colMax: Record<string, number> = {};
  for (const t of p1Tasks) colMax[t.status] = Math.max(colMax[t.status] ?? 0, t.boardOrder ?? 0);
  for (const f of fillers) {
    colMax[f.status] = (colMax[f.status] ?? 0) + 1;
    await prisma.task.create({
      data: {
        projectId: idOf('p1'),
        title: f.title,
        label: f.label,
        group: groupOf(f.label),
        status: f.status,
        priority: 'medium',
        assigneeId: idOf(f.assignee),
        startDate: f.start,
        endDate: f.end,
        boardOrder: (10 + colMax[f.status]) * 1024,
        searchText: f.title.toLowerCase(),
        createdById: idOf('u1'),
        createdAt: kst(addDays(f.start, -3), 10),
        checklist: {
          create: f.items.map(([text, done, due], i) => ({
            text,
            done,
            dueDate: due,
            assigneeId: idOf(f.assignee),
            order: i + 1,
            doneAt: done ? kst(due, 17) : null,
            doneById: done ? idOf(f.assignee) : null,
          })),
        },
      },
    });
  }

  // milestones (gantt diamonds)
  for (const t of mock.tasks.filter((x) => x.milestoneAfter)) {
    await prisma.milestone.create({ data: { projectId: idOf(t.projectId), name: '릴리즈', date: t.milestoneAfter!, group: t.group ?? groupOf(t.label) } });
  }

  // activity: "created" for each mock task, plus the two mockup entries
  for (const t of mock.tasks) {
    await prisma.activity.create({ data: { projectId: idOf(t.projectId), taskId: idOf(t.id), type: 'created', actorId: idOf('u1'), text: '김하늘 님이 Task를 만들었어요', createdAt: kst(addDays(t.start, -2), 10) } });
  }
  const typeOf: Record<string, string> = { a1: 'date_changed', a2: 'assignee_changed' };
  for (const t of mock.tasks) {
    for (const a of t.activity) {
      const hours = Number(/(\d+)시간/.exec(a.at)?.[1] ?? 1);
      await prisma.activity.create({
        data: {
          projectId: idOf(t.projectId),
          taskId: idOf(t.id),
          type: typeOf[a.id] ?? 'comment',
          actorId: idOf(a.userId),
          text: a.text,
          ...((typeOf[a.id] ?? 'comment') === 'comment' ? { commentBody: a.text } : {}),
          createdAt: new Date(now - hours * 3600_000),
        },
      });
    }
  }
  // search seed comments (결제 오류, 로그인, QA 일정 …)
  const userNames = new Map((await prisma.user.findMany({ select: { id: true, name: true } })).map((x) => [x.id, x.name]));
  let ci = 0;
  for (const [mockTaskId, list] of Object.entries(taskComments)) {
    const t = mock.tasks.find((x) => x.id === mockTaskId);
    if (!t) continue;
    for (const c of list) {
      ci++;
      await prisma.activity.create({
        data: {
          projectId: idOf(t.projectId),
          taskId: idOf(t.id),
          type: 'comment',
          actorId: idOf(c.userId),
          text: `${userNames.get(idOf(c.userId)) ?? ''} 님의 댓글`,
          commentBody: c.text,
          createdAt: new Date(now - (30 + ci * 7) * 3600_000),
        },
      });
    }
  }

  const counts = {
    users: await prisma.user.count(),
    projects: await prisma.project.count(),
    tasks: await prisma.task.count(),
    p1Tasks: await prisma.task.count({ where: { projectId: idOf('p1') } }),
    checklist: await prisma.checklistItem.count(),
  };
  console.log('seeded', counts);
  console.log(`login: haneul@example.com / ${SEED_PASSWORD_FROM_ENV ? '(from SEED_PASSWORD)' : SEED_PASSWORD} (workspace admin). All seeded users share this password.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
