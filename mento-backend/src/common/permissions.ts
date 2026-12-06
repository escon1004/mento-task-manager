import type { Role } from './enums';

/** Spec §11.4. Order = display order on the permission screen. */
export const PERMISSION_DEFS = [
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
] as const;

export type Permission = (typeof PERMISSION_DEFS)[number]['id'];
export const PERMISSION_IDS = PERMISSION_DEFS.map((d) => d.id) as Permission[];
/** Workspace-level permission (not in the project matrix): workspace admins only. */
export const WORKSPACE_SETTINGS = 'workspace.settings';

const row = (manager: boolean, member: boolean, viewer: boolean): Record<Role, boolean> => ({ admin: true, manager, member, viewer });

export const DEFAULT_MATRIX: Record<Permission, Record<Role, boolean>> = {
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

export const ROLE_INFO: Record<Role, { label: string; description: string }> = {
  admin: { label: '관리자', description: '모든 권한 · 변경 불가' },
  manager: { label: '매니저', description: '일정·Task 전체 관리' },
  member: { label: '멤버', description: '담당 Task 작업' },
  viewer: { label: '뷰어', description: '조회만 가능 · 외부 협력자' },
};
