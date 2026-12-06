import type { IconName } from '../ui/Icon';

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  badge?: number;
}

export const WORK: NavItem[] = [
  { to: '/dashboard', label: '대시보드', icon: 'dashboard' },
  { to: '/kanban', label: '칸반 보드', icon: 'kanban' },
  { to: '/gantt', label: '간트 차트', icon: 'gantt' },
  { to: '/my-tasks', label: '내 작업', icon: 'mytask' },
];
export const TEAM: NavItem[] = [
  { to: '/members', label: '팀원 관리', icon: 'team' },
  { to: '/permissions', label: '권한 관리', icon: 'shield' },
];
export const SETTINGS: NavItem = { to: '/settings', label: '설정', icon: 'settings' };

export const TABS: NavItem[] = [
  { to: '/dashboard', label: '홈', icon: 'home' },
  { to: '/kanban', label: '칸반', icon: 'kanban' },
  { to: '/gantt', label: '간트', icon: 'gantt' },
  { to: '/members', label: '팀원', icon: 'team' },
  { to: '/agent', label: 'Agent', icon: 'agent' },
];
