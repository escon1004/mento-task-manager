import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { HeaderSearch } from '../search/HeaderSearch';
import { useApp } from '../../store/AppContext';
import { AgentChat, useAgent } from '../chat/AgentChat';
import { MobileProjectSwitcher, ProjectSwitcher } from '../project/ProjectSwitcher';
import { Avatar, Icon, Overlay } from '../ui';
import { SETTINGS, TABS, TEAM, WORK, type NavItem } from './nav';
import { ERROR_EVENT } from '../../api/http';
import './layout.css';

/** API errors the screens don't handle themselves (403 / 404 / 5xx / network) */
function ErrorToast() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let t = 0;
    const on = (e: Event) => {
      setMsg((e as CustomEvent<string>).detail);
      window.clearTimeout(t);
      t = window.setTimeout(() => setMsg(null), 4000);
    };
    window.addEventListener(ERROR_EVENT, on);
    return () => {
      window.removeEventListener(ERROR_EVENT, on);
      window.clearTimeout(t);
    };
  }, []);
  if (!msg) return null;
  return (
    <div className="api-toast" role="alert" onClick={() => setMsg(null)}>
      {msg}
    </div>
  );
}

function Logo() {
  return (
    <NavLink to="/dashboard" className="logo" aria-label="Mento 홈">
      <span className="logo-mark" />
      <span className="logo-text">Mento</span>
    </NavLink>
  );
}

function Header({ onAgent, agentOpen }: { onAgent?: () => void; agentOpen?: boolean }) {
  const { me } = useApp();
  return (
    <header className="app-header">
      <Logo />
      <HeaderSearch />
      <div className="header-actions">
        {onAgent && (
          <button type="button" className={`header-agent-btn ${agentOpen ? 'active' : ''}`} onClick={onAgent} aria-label="Agent 열기">
            <Icon name="agent" size={16} />
            Agent
          </button>
        )}
        <button type="button" className="btn btn-dark-icon notif" aria-label="알림 (새 알림 있음)">
          <Icon name="bell" size={16} />
          <span className="notif-dot" />
        </button>
        <Avatar user={me ? { name: me.name, color: '#9CA3AF' } : undefined} size="md" title={me?.name} />
      </div>
    </header>
  );
}

function MenuItem({ item, compact, myTaskCount, onClick }: { item: NavItem; compact?: boolean; myTaskCount?: number; onClick?: () => void }) {
  const badge = item.to === '/my-tasks' ? myTaskCount : item.badge;
  return (
    <NavLink to={item.to} className={({ isActive }) => `menu-item ${isActive ? 'active' : ''}`} title={compact ? item.label : undefined} onClick={onClick}>
      <span className="menu-icon">
        <Icon name={item.icon} size={14} />
      </span>
      {!compact && <span className="menu-label">{item.label}</span>}
      {!compact && badge ? <span className="menu-badge">{badge}</span> : null}
    </NavLink>
  );
}

function useMyTaskCount() {
  const { tasks, me } = useApp();
  return tasks.filter((t) => t.status !== 'done' && !!me && (t.assigneeId === me.id || t.participantIds.includes(me.id))).length;
}

function Sidebar({ compact }: { compact?: boolean }) {
  const count = useMyTaskCount();
  return (
    <nav className={`sidebar ${compact ? 'compact' : ''}`} aria-label="주 메뉴">
      <ProjectSwitcher compact={compact} />
      <div className="menu-section">{compact ? '' : 'WORK'}</div>
      {WORK.map((i) => (
        <MenuItem key={i.to} item={i} compact={compact} myTaskCount={count} />
      ))}
      <div className="menu-section">{compact ? '' : 'TEAM'}</div>
      {TEAM.map((i) => (
        <MenuItem key={i.to} item={i} compact={compact} />
      ))}
      <div className="sidebar-bottom">
        <MenuItem item={SETTINGS} compact={compact} />
      </div>
    </nav>
  );
}

function MobileTopBar({ onMenu }: { onMenu: () => void }) {
  return (
    <header className="m-topbar">
      <button type="button" className="btn btn-icon" onClick={onMenu} aria-label="메뉴 열기">
        <Icon name="menu" size={22} />
      </button>
      <MobileProjectSwitcher />
      <span style={{ flex: 1 }} />
      <button type="button" className="btn btn-icon notif" aria-label="알림 (새 알림 있음)">
        <Icon name="bell" size={20} />
        <span className="notif-dot" />
      </button>
    </header>
  );
}

function MobileTabBar() {
  return (
    <nav className="m-tabbar" aria-label="하단 탭">
      {TABS.map((t) => (
        <NavLink key={t.to} to={t.to} className={({ isActive }) => `m-tab ${isActive ? 'active' : ''}`}>
          <span className="m-tab-icon">
            <Icon name={t.icon} size={18} />
            {t.to === '/agent' && <span className="m-tab-dot" />}
          </span>
          <span>{t.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

function MobileDrawer({ onClose }: { onClose: () => void }) {
  const { me, logout } = useApp();
  const navigate = useNavigate();
  const count = useMyTaskCount();
  return (
    <Overlay onClose={onClose} className="drawer-overlay">
      <aside className="m-drawer" aria-label="메뉴">
        <div className="m-drawer-head">
          <Avatar user={me ?? undefined} size="lg" />
          <div>
            <div className="m-drawer-name">{me?.name}</div>
            <div className="muted">{me?.email}</div>
          </div>
        </div>
        {[WORK[3], TEAM[1], SETTINGS].map((i) => (
          <MenuItem key={i.to} item={i} myTaskCount={count} onClick={onClose} />
        ))}
        <span style={{ flex: 1 }} />
        <button
          type="button"
          className="menu-item"
          onClick={() => {
            logout();
            navigate('/login');
          }}
        >
          <span className="menu-icon">
            <Icon name="logout" size={14} />
          </span>
          로그아웃
        </button>
      </aside>
    </Overlay>
  );
}

export function AppShell() {
  const bp = useBreakpoint();
  const { pathname } = useLocation();
  const [agentOpen, setAgentOpen] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const { openRequest } = useAgent();

  useEffect(() => {
    setDrawer(false);
  }, [pathname]);

  // e.g. a memory's source link asked to open a conversation
  useEffect(() => {
    if (openRequest && bp === 'tablet') setAgentOpen(true);
  }, [openRequest, bp]);

  if (bp === 'mobile') {
    // task detail is a full-screen page on mobile (no top bar / tab bar)
    const fullScreen = /^\/kanban\/task\//.test(pathname) || pathname === '/projects/new' || pathname === '/settings/llm' || pathname === '/settings/search' || pathname === '/settings/memory';
    return (
      <div className={`m-shell ${fullScreen ? 'full' : ''}`}>
        {!fullScreen && <MobileTopBar onMenu={() => setDrawer(true)} />}
        <main className="m-main">
          <Outlet />
        </main>
        {!fullScreen && <MobileTabBar />}
        {drawer && <MobileDrawer onClose={() => setDrawer(false)} />}
        <ErrorToast />
      </div>
    );
  }

  const tablet = bp === 'tablet';
  return (
    <div className={`shell ${tablet ? 'tablet' : ''}`}>
      <Header onAgent={tablet ? () => setAgentOpen((o) => !o) : undefined} agentOpen={agentOpen} />
      <div className="shell-body">
        <Sidebar compact={tablet} />
        <main className="page">
          <Outlet />
        </main>
        {!tablet && (
          <aside className="agent-panel">
            <AgentChat />
          </aside>
        )}
      </div>
      {tablet && agentOpen && (
        <Overlay onClose={() => setAgentOpen(false)} className="slide-overlay">
          <aside className="agent-slide">
            <AgentChat onClose={() => setAgentOpen(false)} />
          </aside>
        </Overlay>
      )}
      <ErrorToast />
    </div>
  );
}
