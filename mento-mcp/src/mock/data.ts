/**
 * Fixture data for MOCK_BACKEND=1, mirroring mento-frontend/src/api/mockData.ts
 * (same users, projects, tasks) with backend field names from API_REQUEST.md.
 * Four extra p1 tasks give 박민수 six active tasks, so he is overloaded as in the mockups.
 */
export type Role = 'admin' | 'manager' | 'member' | 'viewer';
export type TaskStatus = 'todo' | 'progress' | 'review' | 'done';

export interface MUser { id: string; name: string; email: string; job: string; color: string; workspaceRole?: 'admin' | 'member' }
export interface MProject { id: string; name: string; mark: string; color: string; description: string; startDate: string; endDate: string }
export interface MMember { projectId: string; userId: string | null; email: string; role: Role; vacationUntil?: string | null; vacationFrom?: string | null; invitationId?: string | null; invitedAt?: string | null }
export interface MChecklist { id: string; taskId: string; text: string; done: boolean; dueDate: string; assigneeId: string; order: number; doneAt: string | null; doneBy: string | null }
export interface MTask {
  id: string; projectId: string; title: string; label: string; group: string; status: TaskStatus; priority: 'high' | 'medium' | 'low';
  assigneeId: string; participantIds: string[]; startDate: string; endDate: string; expectedEndDate: string | null;
  boardOrder: number; dependsOn: string[]; description: string; checklist: MChecklist[]; createdBy: string; createdAt: string; updatedAt: string;
}
export interface MActivity { id: string; projectId: string; taskId: string; type: string; actorId: string; text: string; createdAt: string; from?: string | null; to?: string | null; comment: { body: string; mentions: string[] } | null }
export interface MMilestone { id: string; projectId: string; name: string; date: string; group: string | null }
export interface MNotification { id: string; type: string; projectId: string; taskId: string | null; userId: string; actorId: string | null; text: string; createdAt: string; readAt: null }

export const users: MUser[] = [
  { id: 'u1', name: '김하늘', email: 'haneul@example.com', job: 'PM', color: '#6366F1', workspaceRole: 'admin' },
  { id: 'u2', name: '박민수', email: 'minsu@example.com', job: '백엔드', color: '#F59E0B' },
  { id: 'u3', name: '정다온', email: 'daon@example.com', job: '프론트엔드', color: '#0EA5E9' },
  { id: 'u4', name: '최유진', email: 'yujin@example.com', job: '디자인', color: '#EC4899' },
  { id: 'u5', name: '이지은', email: 'jieun@example.com', job: 'QA', color: '#10B981' },
  { id: 'u6', name: '한서준', email: 'seojun@partner.example.com', job: '외부 협력', color: '#64748B' },
  { id: 'u7', name: '오세훈', email: 'sehoon@example.com', job: '백엔드', color: '#8B5CF6' },
  { id: 'u8', name: '강민지', email: 'minji@example.com', job: '마케팅', color: '#F97316' },
  { id: 'u9', name: '윤재석', email: 'jaeseok@example.com', job: '데이터', color: '#14B8A6' },
  { id: 'u10', name: '서예린', email: 'yerin@example.com', job: '디자인', color: '#E11D48' },
  { id: 'u11', name: '문태호', email: 'taeho@example.com', job: '인프라', color: '#0284C7' },
  { id: 'u12', name: '배수아', email: 'sua@example.com', job: 'CS', color: '#65A30D' },
];

export const projects: MProject[] = [
  { id: 'p1', name: '모바일 앱 리뉴얼', mark: 'M', color: '#6366F1', description: '모바일 앱 UI 전면 개편과 로그인·결제 흐름 개선', startDate: '2026-11-02', endDate: '2027-01-29' },
  { id: 'p2', name: '고객센터 개편', mark: '고', color: '#10B981', description: '', startDate: '2026-10-12', endDate: '2027-02-12' },
  { id: 'p3', name: '2027 마케팅 캠페인', mark: '마', color: '#F59E0B', description: '', startDate: '2026-11-16', endDate: '2027-03-31' },
  { id: 'p4', name: '사내 위키 구축', mark: '위', color: '#EC4899', description: '', startDate: '2026-09-01', endDate: '2026-12-31' },
  { id: 'p5', name: '데이터 파이프라인', mark: '데', color: '#0EA5E9', description: '', startDate: '2026-08-03', endDate: '2027-04-30' },
];

const mem = (projectId: string, userId: string, role: Role, extra: Partial<MMember> = {}): MMember => ({
  projectId, userId, role, email: users.find((u) => u.id === userId)!.email, ...extra,
});

export const members: MMember[] = [
  mem('p1', 'u1', 'admin'), mem('p1', 'u2', 'manager'), mem('p1', 'u3', 'member'), mem('p1', 'u4', 'member'),
  mem('p1', 'u5', 'member', { vacationFrom: '2026-12-04', vacationUntil: '2026-12-08' }), mem('p1', 'u6', 'viewer'),
  { projectId: 'p1', userId: null, email: 'yoon@example.com', role: 'member', invitationId: 'inv1', invitedAt: '2026-12-05T10:00:00+09:00' },
  mem('p2', 'u12', 'admin'), mem('p2', 'u1', 'manager'), mem('p2', 'u3', 'member'), mem('p2', 'u4', 'member'),
  mem('p3', 'u8', 'admin'), mem('p3', 'u1', 'member'), mem('p3', 'u4', 'member'), mem('p3', 'u10', 'manager'), mem('p3', 'u6', 'viewer'),
  mem('p4', 'u1', 'admin'), mem('p4', 'u11', 'member'), mem('p4', 'u7', 'member'),
  mem('p5', 'u9', 'admin'), mem('p5', 'u1', 'viewer'), mem('p5', 'u7', 'manager'), mem('p5', 'u11', 'member'),
  mem('p5', 'u2', 'member'), mem('p5', 'u5', 'member'), mem('p5', 'u12', 'member'),
];

const d = (day: number) => `2026-12-${String(day).padStart(2, '0')}`;
let cid = 0;

type ItemSpec = [text: string, done: boolean, dueDay: number, assigneeId?: string];
function task(
  base: Omit<MTask, 'checklist' | 'description' | 'createdBy' | 'createdAt' | 'updatedAt' | 'expectedEndDate' | 'dependsOn' | 'participantIds' | 'boardOrder'> &
    Partial<Pick<MTask, 'expectedEndDate' | 'dependsOn' | 'participantIds' | 'boardOrder' | 'description'>>,
  items: ItemSpec[],
): MTask {
  return {
    expectedEndDate: null, dependsOn: [], participantIds: [], boardOrder: 1024, description: '',
    createdBy: 'u1', createdAt: '2026-11-30T10:00:00+09:00', updatedAt: '2026-12-05T18:00:00+09:00',
    ...base,
    checklist: items.map(([text, done, dueDay, assigneeId], i) => ({
      id: `c${++cid}`, taskId: base.id, text, done, dueDate: d(dueDay), assigneeId: assigneeId ?? base.assigneeId,
      order: i + 1, doneAt: done ? `${d(Math.min(dueDay, 6))}T17:00:00+09:00` : null, doneBy: done ? (assigneeId ?? base.assigneeId) : null,
    })),
  };
}
const seq = (names: string[], done: number, startDay: number, step = 1, assigneeId?: string): ItemSpec[] =>
  names.map((n, i) => [n, i < done, Math.min(startDay + i * step, 15), assigneeId]);
const many = (n: number, done: number, prefix: string, startDay = 1): ItemSpec[] =>
  seq(Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`), done, startDay);

export const tasks: MTask[] = [
  task({ id: 't1', projectId: 'p1', title: '요구사항 정의', label: 'plan', group: 'plan', status: 'done', priority: 'high', assigneeId: 'u1', startDate: d(1), endDate: d(3) },
    [['이해관계자 인터뷰', true, 1], ['기능 목록 정리', true, 2], ['우선순위 확정', true, 2], ['요구사항 문서 배포', true, 3]]),
  task({ id: 't2', projectId: 'p1', title: '결제 정책 정리', label: 'plan', group: 'plan', status: 'todo', priority: 'medium', assigneeId: 'u1', participantIds: ['u2'], startDate: d(6), endDate: d(9), boardOrder: 3072 },
    [['기존 정책 검토', true, 6], ['환불 규정 정리', false, 7], ['PG사 조건 비교', false, 8, 'u2'], ['법무 검토 요청', false, 9], ['정책 문서 확정', false, 13]]),
  task({ id: 't3', projectId: 'p1', title: '디자인 시스템 정리', label: 'design', group: 'design', status: 'review', priority: 'high', assigneeId: 'u4', participantIds: ['u3'], startDate: d(2), endDate: d(9) },
    seq(['컬러 토큰', '타이포 스케일', '버튼·입력 컴포넌트', '아이콘 세트', '문서화'], 5, 2)),
  task({ id: 't4', projectId: 'p1', title: '온보딩 일러스트', label: 'design', group: 'design', status: 'todo', priority: 'low', assigneeId: 'u4', participantIds: ['u1'], startDate: d(9), endDate: d(12) },
    seq(['콘셉트 스케치', '컬러 시안', '최종 일러스트 3종', '앱 적용 가이드'], 0, 9)),
  task({ id: 't5', projectId: 'p1', title: 'DB 스키마 설계', label: 'back', group: 'dev', status: 'done', priority: 'high', assigneeId: 'u2', startDate: d(1), endDate: d(2), boardOrder: 2048 },
    seq(['ERD 초안', '테이블 정의', '인덱스 설계', '마이그레이션 스크립트', '리뷰 반영'], 5, 2, 0)),
  task({ id: 't6', projectId: 'p1', title: 'API 연동', label: 'back', group: 'dev', status: 'progress', priority: 'high', assigneeId: 'u2', participantIds: ['u3', 'u1'], startDate: d(3), endDate: d(4), expectedEndDate: d(6), dependsOn: ['t5'], boardOrder: 2048 },
    [['인증 API', true, 3], ['사용자 API', true, 4], ['결제 API', false, 5], ['알림 API', false, 6], ['에러 코드 정리', false, 6], ['API 문서', false, 6]]),
  task({ id: 't7', projectId: 'p1', title: '대시보드 차트', label: 'front', group: 'dev', status: 'review', priority: 'medium', assigneeId: 'u3', startDate: d(3), endDate: d(7), boardOrder: 2048 },
    seq(['차트 라이브러리 선정', '라인 차트', '도넛 차트', '반응형 대응', '로딩 스켈레톤', 'QA 반영'], 6, 3)),
  task({ id: 't8', projectId: 'p1', title: '로그인 화면 개발', label: 'front', group: 'dev', status: 'progress', priority: 'high', assigneeId: 'u3', participantIds: ['u2', 'u4'], startDate: d(4), endDate: d(8), dependsOn: ['t6'] },
    [['로그인 UI 마크업', true, 4], ['이메일·비밀번호 유효성 검사', true, 5], ['소셜 로그인 버튼 배치', true, 5], ['로그인 API 연결', false, 7, 'u2'], ['에러 메시지 처리', false, 8]]),
  task({ id: 't9', projectId: 'p1', title: '알림 서버 구축', label: 'back', group: 'dev', status: 'todo', priority: 'medium', assigneeId: 'u2', participantIds: ['u1'], startDate: d(10), endDate: d(15), boardOrder: 2048 },
    seq(['푸시 서비스 선정', '큐 구성', '발송 API'], 0, 10, 2)),
  task({ id: 't10', projectId: 'p1', title: 'QA 시나리오 작성', label: 'qa', group: 'qa', status: 'progress', priority: 'high', assigneeId: 'u5', participantIds: ['u1'], startDate: d(3), endDate: d(5), expectedEndDate: d(6), boardOrder: 3072 },
    seq(['로그인 시나리오', '회원가입 시나리오', '결제 시나리오', '알림 시나리오', '마이페이지 시나리오', '설정 시나리오', '회귀 테스트 시나리오'], 4, 3)),
  task({ id: 't11', projectId: 'p1', title: '통합 테스트', label: 'qa', group: 'qa', status: 'todo', priority: 'medium', assigneeId: 'u5', startDate: d(11), endDate: d(13), dependsOn: ['t8', 't10'], boardOrder: 4096 },
    seq(['테스트 환경 구성', '시나리오 실행', '결함 리포트'], 0, 11)),
  // extra p1 work for 박민수 (keeps him at 6 active tasks → overloaded)
  task({ id: 't12', projectId: 'p1', title: '결제 API 서버', label: 'back', group: 'dev', status: 'progress', priority: 'high', assigneeId: 'u2', startDate: d(2), endDate: d(9), boardOrder: 4096 },
    seq(['PG 연동 설계', '결제 승인 API', '취소·환불 API', '웹훅 처리'], 1, 3, 2)),
  task({ id: 't13', projectId: 'p1', title: '푸시 토큰 저장', label: 'back', group: 'dev', status: 'review', priority: 'low', assigneeId: 'u2', startDate: d(1), endDate: d(8), boardOrder: 3072 },
    seq(['토큰 테이블', '등록 API', '만료 처리'], 3, 2)),
  task({ id: 't14', projectId: 'p1', title: '관리자 API', label: 'back', group: 'dev', status: 'todo', priority: 'medium', assigneeId: 'u2', startDate: d(2), endDate: d(11), boardOrder: 5120 },
    seq(['권한 체크 미들웨어', '사용자 관리 API', '통계 API'], 0, 7)),
  task({ id: 't15', projectId: 'p1', title: '로그 수집', label: 'back', group: 'dev', status: 'progress', priority: 'low', assigneeId: 'u2', startDate: d(1), endDate: d(10), boardOrder: 6144 },
    seq(['로그 포맷 정의', '수집 에이전트 설정', '대시보드 연결'], 1, 3, 3)),

  task({ id: 't20', projectId: 'p2', title: 'FAQ 개편', label: 'plan', group: 'plan', status: 'progress', priority: 'medium', assigneeId: 'u12', startDate: d(2), endDate: d(9) }, many(4, 2, '카테고리')),
  task({ id: 't21', projectId: 'p2', title: '상담 챗봇 UI', label: 'front', group: 'dev', status: 'todo', priority: 'high', assigneeId: 'u3', startDate: d(7), endDate: d(12) }, many(5, 0, '화면', 7)),
  task({ id: 't22', projectId: 'p2', title: '티켓 시스템 연동', label: 'back', group: 'dev', status: 'progress', priority: 'high', assigneeId: 'u1', startDate: d(1), endDate: d(4), expectedEndDate: d(6) }, many(4, 1, '연동 단계')),
  task({ id: 't30', projectId: 'p3', title: '캠페인 콘셉트', label: 'plan', group: 'plan', status: 'review', priority: 'high', assigneeId: 'u8', startDate: d(1), endDate: d(7) }, many(3, 3, '시안')),
  task({ id: 't31', projectId: 'p3', title: '키 비주얼 제작', label: 'design', group: 'design', status: 'progress', priority: 'high', assigneeId: 'u10', participantIds: ['u4'], startDate: d(5), endDate: d(12) }, many(5, 2, '비주얼')),
  task({ id: 't40', projectId: 'p4', title: '문서 구조 설계', label: 'plan', group: 'plan', status: 'done', priority: 'medium', assigneeId: 'u1', startDate: d(1), endDate: d(3) }, many(3, 3, '섹션')),
  task({ id: 't41', projectId: 'p4', title: '검색 기능', label: 'back', group: 'dev', status: 'progress', priority: 'medium', assigneeId: 'u7', startDate: d(4), endDate: d(11) }, many(4, 1, '단계', 4)),
  task({ id: 't50', projectId: 'p5', title: '수집 파이프라인', label: 'back', group: 'dev', status: 'progress', priority: 'high', assigneeId: 'u9', startDate: d(1), endDate: d(5), expectedEndDate: d(7) }, many(6, 3, '커넥터')),
  task({ id: 't51', projectId: 'p5', title: '품질 검증 규칙', label: 'qa', group: 'qa', status: 'todo', priority: 'medium', assigneeId: 'u5', startDate: d(8), endDate: d(14) }, many(4, 0, '규칙', 8)),
];

export const milestones: MMilestone[] = [
  { id: 'm1', projectId: 'p1', name: '릴리즈', date: '2026-12-14', group: 'qa' },
  { id: 'm2', projectId: 'p1', name: '베타 오픈', date: '2027-01-15', group: null },
  { id: 'm3', projectId: 'p5', name: '1차 적재', date: '2026-12-18', group: 'dev' },
];

export const activities: MActivity[] = [
  { id: 'a1', projectId: 'p1', taskId: 't6', type: 'date_changed', actorId: 'u2', text: "박민수 님이 'API 연동' 예상 종료일을 12.06으로 연장함", createdAt: '2026-12-06T09:00:00+09:00', from: '2026-12-04', to: '2026-12-06', comment: null },
  { id: 'a2', projectId: 'p1', taskId: 't8', type: 'assignee_changed', actorId: 'u3', text: "박민수 님이 '로그인 API 연결' 담당자로 지정됨", createdAt: '2026-12-06T08:13:00+09:00', from: '정다온', to: '박민수', comment: null },
  { id: 'a3', projectId: 'p1', taskId: 't7', type: 'status_changed', actorId: 'u3', text: "정다온 님이 '대시보드 차트'를 검토로 옮김", createdAt: '2026-12-05T17:40:00+09:00', from: 'progress', to: 'review', comment: null },
  { id: 'a4', projectId: 'p1', taskId: 't3', type: 'checklist_done', actorId: 'u4', text: "최유진 님이 '문서화'를 완료함", createdAt: '2026-12-05T16:20:00+09:00', from: null, to: null, comment: null },
  { id: 'a5', projectId: 'p1', taskId: 't6', type: 'comment', actorId: 'u3', text: '정다온 님의 댓글', createdAt: '2026-12-05T15:02:00+09:00', from: null, to: null, comment: { body: '@박민수 결제 API 응답 스펙 언제쯤 나올까요? 결제 오류 코드 정의가 필요해요', mentions: ['u2'] } },
  { id: 'a6', projectId: 'p1', taskId: 't5', type: 'status_changed', actorId: 'u2', text: "박민수 님이 'DB 스키마 설계'를 완료로 옮김", createdAt: '2026-12-02T18:10:00+09:00', from: 'review', to: 'done', comment: null },
  { id: 'a7', projectId: 'p1', taskId: 't1', type: 'status_changed', actorId: 'u1', text: "김하늘 님이 '요구사항 정의'를 완료로 옮김", createdAt: '2026-12-03T11:30:00+09:00', from: 'review', to: 'done', comment: null },
  { id: 'a8', projectId: 'p1', taskId: 't10', type: 'date_changed', actorId: 'u5', text: "이지은 님이 'QA 시나리오 작성' 예상 종료일을 12.06으로 연장함", createdAt: '2026-12-04T10:05:00+09:00', from: '2026-12-05', to: '2026-12-06', comment: null },
  { id: 'a9', projectId: 'p1', taskId: 't13', type: 'status_changed', actorId: 'u2', text: "박민수 님이 '푸시 토큰 저장'을 검토로 옮김", createdAt: '2026-12-04T19:00:00+09:00', from: 'progress', to: 'review', comment: null },
];

export const notifications: MNotification[] = [];

export interface MMemory { id: string; scope: 'user' | 'project'; userId: string | null; projectId: string | null; text: string; createdAt: string }
export const memories: MMemory[] = [
  { id: 'mem1', scope: 'user', userId: 'u1', projectId: null, text: '김하늘은 지연 보고를 받을 때 담당자와 D+n을 함께 보는 걸 선호함', createdAt: '2026-12-01T10:00:00+09:00' },
  { id: 'mem2', scope: 'project', userId: null, projectId: 'p1', text: '결제 API는 1월 말까지 박민수가 맡기로 결정함 (12월 2일 회의)', createdAt: '2026-12-02T15:00:00+09:00' },
  { id: 'mem3', scope: 'project', userId: null, projectId: 'p1', text: '릴리즈(12-14) 전에는 일정 변경 시 PM 확인을 거치기로 함', createdAt: '2026-12-03T11:00:00+09:00' },
];

/** Default permission matrix (frontend mockData.ts / API_REQUEST §11.4). */
const row = (manager: boolean, member: boolean, viewer: boolean) => ({ admin: true, manager, member, viewer });
export const permissionMatrix: Record<string, Record<Role, boolean>> = {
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
