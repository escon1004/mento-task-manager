// Copied from mento-frontend/src/api/mockData.ts so the seed matches the mockups. Do not edit by hand; re-copy if the mock changes.
import type {
  PermissionDef,
  PermissionMatrix,
  Project,
  ProjectMember,
  Role,
  Task,
  User,
  WeeklySchedule,
} from './seed-types';

/** The mock "today" so data lines up with the mockups (gantt today line on 12.06). */
export const TODAY = '2026-12-06';
export const CURRENT_USER_ID = 'u1';

export const users: User[] = [
  { id: 'u1', name: '김하늘', email: 'haneul@example.com', job: 'PM', color: '#6366F1', online: true, workspaceRole: 'admin' },
  { id: 'u2', name: '박민수', email: 'minsu@example.com', job: '백엔드', color: '#F59E0B', online: true },
  { id: 'u3', name: '정다온', email: 'daon@example.com', job: '프론트엔드', color: '#0EA5E9', online: true },
  { id: 'u4', name: '최유진', email: 'yujin@example.com', job: '디자인', color: '#EC4899', online: false },
  { id: 'u5', name: '이지은', email: 'jieun@example.com', job: 'QA', color: '#10B981', online: false },
  { id: 'u6', name: '한서준', email: 'seojun@partner.example.com', job: '외부 협력', color: '#64748B', online: false },
  { id: 'u7', name: '오세훈', email: 'sehoon@example.com', job: '백엔드', color: '#8B5CF6' },
  { id: 'u8', name: '강민지', email: 'minji@example.com', job: '마케팅', color: '#F97316' },
  { id: 'u9', name: '윤재석', email: 'jaeseok@example.com', job: '데이터', color: '#14B8A6' },
  { id: 'u10', name: '서예린', email: 'yerin@example.com', job: '디자인', color: '#E11D48' },
  { id: 'u11', name: '문태호', email: 'taeho@example.com', job: '인프라', color: '#0284C7' },
  { id: 'u12', name: '배수아', email: 'sua@example.com', job: 'CS', color: '#65A30D' },
];

const stats = (total: number, done: number, progress: number, review: number, delayed = 0) => ({
  total,
  done,
  progress,
  review,
  todo: total - done - progress,
  dueThisWeek: Math.round(total / 5),
  dueToday: 1,
  delayed,
});

export const projects: Project[] = [
  {
    id: 'p1', name: '모바일 앱 리뉴얼', mark: 'M', color: '#6366F1', start: '2026-11-02', end: '2027-01-29',
    description: '모바일 앱 UI 전면 개편과 로그인·결제 흐름 개선',
    stats: { total: 48, done: 21, progress: 17, review: 4, todo: 10, dueThisWeek: 9, dueToday: 1, delayed: 2 },
    lastOpenedAt: 5,
  },
  { id: 'p2', name: '고객센터 개편', mark: '고', color: '#10B981', start: '2026-10-12', end: '2027-02-12', stats: stats(23, 9, 8, 2, 1), lastOpenedAt: 4 },
  { id: 'p3', name: '2027 마케팅 캠페인', mark: '마', color: '#F59E0B', start: '2026-11-16', end: '2027-03-31', stats: stats(31, 6, 11, 3), lastOpenedAt: 3 },
  { id: 'p4', name: '사내 위키 구축', mark: '위', color: '#EC4899', start: '2026-09-01', end: '2026-12-31', stats: stats(12, 8, 3, 1) },
  { id: 'p5', name: '데이터 파이프라인', mark: '데', color: '#0EA5E9', start: '2026-08-03', end: '2027-04-30', stats: stats(40, 18, 12, 5, 3) },
];

const m = (projectId: string, userId: string, role: Role, weeklyProgress?: number, activeTasks?: number): ProjectMember => {
  const u = users.find((x) => x.id === userId)!;
  return { projectId, userId, email: u.email, role, status: { kind: 'active' }, weeklyProgress, activeTaskCount: activeTasks ?? Math.round((weeklyProgress ?? 0) / 20) };
};

export const members: ProjectMember[] = [
  m('p1', 'u1', 'admin', 72, 4),
  m('p1', 'u2', 'manager', 38, 6),
  m('p1', 'u3', 'member', 64, 5),
  m('p1', 'u4', 'member', 88, 3),
  { ...m('p1', 'u5', 'member', 51, 4), status: { kind: 'vacation', until: '2026-12-08' } },
  m('p1', 'u6', 'viewer', 0, 0),
  { projectId: 'p1', userId: null, email: 'yoon@example.com', role: 'member', status: { kind: 'invited', sentAt: '2026-12-05' } },

  m('p2', 'u12', 'admin', 60), m('p2', 'u1', 'manager', 55), m('p2', 'u3', 'member', 40), m('p2', 'u4', 'member', 70),
  m('p3', 'u8', 'admin', 45), m('p3', 'u1', 'member', 30), m('p3', 'u4', 'member', 65), m('p3', 'u10', 'manager', 50), m('p3', 'u6', 'viewer', 0),
  m('p4', 'u1', 'admin', 80), m('p4', 'u11', 'member', 66), m('p4', 'u7', 'member', 52),
  m('p5', 'u9', 'admin', 48), m('p5', 'u1', 'viewer', 0), m('p5', 'u7', 'manager', 61), m('p5', 'u11', 'member', 44),
  m('p5', 'u2', 'member', 39), m('p5', 'u5', 'member', 58), m('p5', 'u12', 'member', 35),
];

let cid = 0;
const cl = (text: string, done: boolean, due: string, assigneeId: string) => ({
  id: `c${++cid}`, text, done, due: `2026-12-${due}`, assigneeId,
});
const many = (n: number, done: number, assigneeId: string, prefix: string, startDay = 1) =>
  Array.from({ length: n }, (_, i) =>
    cl(`${prefix} ${i + 1}`, i < done, String(Math.min(startDay + i, 15)).padStart(2, '0'), assigneeId),
  );

const d = (day: number) => `2026-12-${String(day).padStart(2, '0')}`;

export const tasks: Task[] = [
  {
    id: 't1', boardOrder: 1, projectId: 'p1', title: '요구사항 정의', label: 'plan', group: 'plan', status: 'done', assigneeId: 'u1',
    participantIds: [], priority: 'high', start: d(1), end: d(3),
    checklist: [
      cl('이해관계자 인터뷰', true, '01', 'u1'), cl('기능 목록 정리', true, '02', 'u1'),
      cl('우선순위 확정', true, '02', 'u1'), cl('요구사항 문서 배포', true, '03', 'u1'),
    ], activity: [],
  },
  {
    id: 't2', boardOrder: 3, projectId: 'p1', title: '결제 정책 정리', label: 'plan', group: 'plan', status: 'todo', assigneeId: 'u1',
    participantIds: ['u2'], priority: 'medium', start: d(6), end: d(9),
    checklist: [
      cl('기존 정책 검토', true, '06', 'u1'), cl('환불 규정 정리', false, '07', 'u1'), cl('PG사 조건 비교', false, '08', 'u2'),
      cl('법무 검토 요청', false, '09', 'u1'), cl('정책 문서 확정', false, '13', 'u1'),
    ], activity: [],
  },
  {
    id: 't3', boardOrder: 1, projectId: 'p1', title: '디자인 시스템 정리', label: 'design', group: 'design', status: 'review', assigneeId: 'u4',
    participantIds: ['u3'], priority: 'high', start: d(2), end: d(9),
    checklist: many(5, 5, 'u4', '컴포넌트 정의', 2).map((c, i) => ({ ...c, text: ['컬러 토큰', '타이포 스케일', '버튼·입력 컴포넌트', '아이콘 세트', '문서화'][i] })),
    activity: [], milestoneAfter: undefined,
  },
  {
    id: 't4', boardOrder: 1, projectId: 'p1', title: '온보딩 일러스트', label: 'design', group: 'design', status: 'todo', assigneeId: 'u4',
    participantIds: ['u1'], priority: 'low', start: d(9), end: d(12),
    checklist: ['콘셉트 스케치', '컬러 시안', '최종 일러스트 3종', '앱 적용 가이드'].map((t, i) => cl(t, false, String(9 + i).padStart(2, '0'), 'u4')),
    activity: [],
  },
  {
    id: 't5', boardOrder: 2, projectId: 'p1', title: 'DB 스키마 설계', label: 'back', group: 'dev', status: 'done', assigneeId: 'u2',
    participantIds: [], priority: 'high', start: d(1), end: d(2),
    checklist: ['ERD 초안', '테이블 정의', '인덱스 설계', '마이그레이션 스크립트', '리뷰 반영'].map((t) => cl(t, true, '02', 'u2')),
    activity: [],
  },
  {
    id: 't6', boardOrder: 2, projectId: 'p1', title: 'API 연동', label: 'back', group: 'dev', status: 'progress', assigneeId: 'u2',
    participantIds: ['u3', 'u1'], priority: 'high', start: d(3), end: d(4), delayedEnd: d(6), dependsOn: ['t5'],
    checklist: ['인증 API', '사용자 API', '결제 API', '알림 API', '에러 코드 정리', 'API 문서'].map((t, i) =>
      cl(t, i < 2, String(3 + Math.min(i, 3)).padStart(2, '0'), 'u2')),
    activity: [{ id: 'a1', userId: 'u2', text: "'결제 API' 일정이 12.06으로 연장됨", at: '1시간 전' }],
  },
  {
    id: 't7', boardOrder: 2, projectId: 'p1', title: '대시보드 차트', label: 'front', group: 'dev', status: 'review', assigneeId: 'u3',
    participantIds: [], priority: 'medium', start: d(3), end: d(7),
    checklist: ['차트 라이브러리 선정', '라인 차트', '도넛 차트', '반응형 대응', '로딩 스켈레톤', 'QA 반영'].map((t, i) => cl(t, true, String(3 + Math.min(i, 4)).padStart(2, '0'), 'u3')),
    activity: [],
  },
  {
    id: 't8', boardOrder: 1, projectId: 'p1', title: '로그인 화면 개발', label: 'front', group: 'dev', status: 'progress', assigneeId: 'u3',
    participantIds: ['u2', 'u4'], priority: 'high', start: d(4), end: d(8),
    checklist: [
      cl('로그인 UI 마크업', true, '04', 'u3'),
      cl('이메일·비밀번호 유효성 검사', true, '05', 'u3'),
      cl('소셜 로그인 버튼 배치', true, '05', 'u3'),
      cl('로그인 API 연결', false, '07', 'u2'),
      cl('에러 메시지 처리', false, '08', 'u3'),
    ],
    activity: [{ id: 'a2', userId: 'u2', text: "박민수 님이 '로그인 API 연결' 담당자로 지정됨", at: '2시간 전' }],
  },
  {
    id: 't9', boardOrder: 2, projectId: 'p1', title: '알림 서버 구축', label: 'back', group: 'dev', status: 'todo', assigneeId: 'u2',
    participantIds: ['u1'], priority: 'medium', start: d(10), end: d(15),
    checklist: ['푸시 서비스 선정', '큐 구성', '발송 API'].map((t, i) => cl(t, false, String(10 + i * 2).padStart(2, '0'), 'u2')),
    activity: [],
  },
  {
    id: 't10', boardOrder: 3, projectId: 'p1', title: 'QA 시나리오 작성', label: 'qa', group: 'qa', status: 'progress', assigneeId: 'u5',
    participantIds: ['u1'], priority: 'high', start: d(3), end: d(5), delayedEnd: d(6),
    checklist: ['로그인', '회원가입', '결제', '알림', '마이페이지', '설정', '회귀 테스트'].map((t, i) =>
      cl(`${t} 시나리오`, i < 4, String(3 + Math.min(i, 2)).padStart(2, '0'), 'u5')),
    activity: [],
  },
  {
    id: 't11', projectId: 'p1', title: '통합 테스트', label: 'qa', group: 'qa', status: 'todo', assigneeId: 'u5',
    participantIds: [], priority: 'medium', start: d(11), end: d(13), milestoneAfter: d(14),
    checklist: ['테스트 환경 구성', '시나리오 실행', '결함 리포트'].map((t, i) => cl(t, false, String(11 + i).padStart(2, '0'), 'u5')),
    activity: [],
  },
  // a few tasks in other projects so switching projects shows different data
  {
    id: 't20', projectId: 'p2', title: 'FAQ 개편', label: 'plan', group: 'plan', status: 'progress', assigneeId: 'u12',
    participantIds: [], priority: 'medium', start: d(2), end: d(9),
    checklist: many(4, 2, 'u12', '카테고리'), activity: [],
  },
  {
    id: 't21', projectId: 'p2', title: '상담 챗봇 UI', label: 'front', group: 'dev', status: 'todo', assigneeId: 'u3',
    participantIds: [], priority: 'high', start: d(7), end: d(12),
    checklist: many(5, 0, 'u3', '화면', 7), activity: [],
  },
  {
    id: 't22', projectId: 'p2', title: '티켓 시스템 연동', label: 'back', group: 'dev', status: 'progress', assigneeId: 'u1',
    participantIds: [], priority: 'high', start: d(1), end: d(4), delayedEnd: d(6),
    checklist: many(4, 1, 'u1', '연동 단계'), activity: [],
  },
  {
    id: 't30', projectId: 'p3', title: '캠페인 콘셉트', label: 'plan', group: 'plan', status: 'review', assigneeId: 'u8',
    participantIds: [], priority: 'high', start: d(1), end: d(7),
    checklist: many(3, 3, 'u8', '시안'), activity: [],
  },
  {
    id: 't31', projectId: 'p3', title: '키 비주얼 제작', label: 'design', group: 'design', status: 'progress', assigneeId: 'u10',
    participantIds: ['u4'], priority: 'high', start: d(5), end: d(12),
    checklist: many(5, 2, 'u10', '비주얼'), activity: [],
  },
  {
    id: 't40', projectId: 'p4', title: '문서 구조 설계', label: 'plan', group: 'plan', status: 'done', assigneeId: 'u1',
    participantIds: [], priority: 'medium', start: d(1), end: d(3), checklist: many(3, 3, 'u1', '섹션'), activity: [],
  },
  {
    id: 't41', projectId: 'p4', title: '검색 기능', label: 'back', group: 'dev', status: 'progress', assigneeId: 'u7',
    participantIds: [], priority: 'medium', start: d(4), end: d(11), checklist: many(4, 1, 'u7', '단계', 4), activity: [],
  },
  {
    id: 't50', projectId: 'p5', title: '수집 파이프라인', label: 'back', group: 'dev', status: 'progress', assigneeId: 'u9',
    participantIds: [], priority: 'high', start: d(1), end: d(5), delayedEnd: d(7), checklist: many(6, 3, 'u9', '커넥터'), activity: [],
  },
  {
    id: 't51', projectId: 'p5', title: '품질 검증 규칙', label: 'qa', group: 'qa', status: 'todo', assigneeId: 'u5',
    participantIds: [], priority: 'medium', start: d(8), end: d(14), checklist: many(4, 0, 'u5', '규칙', 8), activity: [],
  },
];

export const permissionDefs: PermissionDef[] = [
  { id: 'member.invite', group: '팀원', label: '팀원 추가·초대' },
  { id: 'member.remove', group: '팀원', label: '팀원 제외' },
  { id: 'member.role', group: '팀원', label: '역할·권한 변경' },
  { id: 'project.edit', group: '프로젝트', label: '프로젝트 정보 수정' },
  { id: 'project.archive', group: '프로젝트', label: '프로젝트 보관·삭제' },
  { id: 'project.gantt', group: '프로젝트', label: '간트 일정 수정' },
  { id: 'task.create', group: 'Task', label: 'Task 생성' },
  { id: 'task.editOwn', group: 'Task', label: '담당 Task 수정·상태 변경' },
  { id: 'task.editAll', group: 'Task', label: '모든 Task 수정' },
  { id: 'task.delete', group: 'Task', label: 'Task 삭제' },
  { id: 'task.checklist', group: 'Task', label: '체크리스트 편집' },
  { id: 'view.boards', group: '조회', label: '대시보드·칸반·간트 조회' },
  { id: 'view.schedule', group: '조회', label: '팀원 일정 조회' },
];

const row = (manager: boolean, member: boolean, viewer: boolean) => ({ admin: true, manager, member, viewer });

export const defaultPermissions: PermissionMatrix = {
  'member.invite': row(true, false, false),
  'member.remove': row(true, false, false),
  'member.role': row(false, false, false),
  'project.edit': row(true, false, false),
  'project.archive': row(false, false, false),
  'project.gantt': row(true, false, false),
  'task.create': row(true, true, false),
  'task.editOwn': row(true, true, false),
  'task.editAll': row(true, false, false),
  'task.delete': row(true, false, false),
  'task.checklist': row(true, true, false),
  'view.boards': row(true, true, true),
  'view.schedule': row(true, true, true),
};

export const weeklySchedule: WeeklySchedule = {
  days: ['월 7', '화 8', '수 9', '목 10', '금 11'],
  rows: [
    { userId: 'u1', cells: [2, 3, 2, 2, 1].map((count) => ({ count })) },
    { userId: 'u2', cells: [4, 4, 3, 3, 2].map((count) => ({ count })) },
    { userId: 'u3', cells: [2, 2, 3, 1, 1].map((count) => ({ count })) },
    { userId: 'u4', cells: [1, 2, 1, 2, null].map((count) => ({ count })) },
    { userId: 'u5', cells: [{ count: null, vacation: true }, { count: null, vacation: true }, { count: 3 }, { count: 3 }, { count: 2 }] },
    { userId: 'u6', cells: [null, null, 1, null, null].map((count) => ({ count })) },
  ],
};
