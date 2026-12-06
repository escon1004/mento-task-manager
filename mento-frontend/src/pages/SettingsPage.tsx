import { NavLink, useNavigate, useParams } from 'react-router-dom';
import { Avatar, Button, Card, Icon } from '../components/ui';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { useApp } from '../store/AppContext';
import { useLlm } from '../store/LlmContext';
import { LlmSettingsPanel } from './LlmSettingsPage';
import { MemorySettingsPanel } from './MemorySettingsPage';
import { SearchSettingsPanel } from './SearchSettingsPage';
import './pages.css';
import './settings.css';

const TABS = [
  { key: 'general', to: '/settings', label: '일반' },
  { key: 'team', to: '/settings/team', label: '팀·초대' },
  { key: 'llm', to: '/settings/llm', label: 'LLM' },
  { key: 'search', to: '/settings/search', label: '검색' },
  { key: 'memory', to: '/settings/memory', label: '메모리' },
  { key: 'notifications', to: '/settings/notifications', label: '알림' },
] as const;

function GeneralSettings() {
  const navigate = useNavigate();
  const { me, logout, project } = useApp();
  return (
    <div className="settings-stack">
      <Card className="panel settings-card">
        <h2 className="panel-title">내 계정</h2>
        <div className="settings-row">
          <Avatar user={me ?? undefined} size="lg" />
          <div>
            <strong>{me?.name}</strong>
            <p className="muted">
              {me?.email} · {me?.job} · 워크스페이스 {me?.workspaceRole === 'admin' ? '관리자' : '멤버'}
            </p>
          </div>
        </div>
      </Card>
      <Card className="panel settings-card">
        <h2 className="panel-title">현재 프로젝트</h2>
        <p className="muted">{project?.name}</p>
        <div className="settings-actions">
          <Button variant="secondary" onClick={() => navigate('/permissions')}>
            권한 관리
          </Button>
          <Button variant="secondary" onClick={() => navigate('/projects/new')}>
            새 프로젝트 만들기
          </Button>
        </div>
      </Card>
      <Card className="panel settings-card">
        <h2 className="panel-title">로그아웃</h2>
        <div>
          <Button
            variant="secondary"
            onClick={() => {
              logout();
              navigate('/login');
            }}
          >
            로그아웃
          </Button>
        </div>
      </Card>
    </div>
  );
}

function ComingSoon({ title }: { title: string }) {
  return (
    <Card className="panel settings-card">
      <h2 className="panel-title">{title}</h2>
      <p className="muted">준비 중인 설정이에요.</p>
    </Card>
  );
}

/** Mobile /settings: a list; LLM opens as its own full-screen page. */
function MobileSettings() {
  const { settings } = useLlm();
  return (
    <div className="settings">
      <div className="m-page-title">
        <h1>설정</h1>
      </div>
      <Card className="m-settings-list">
        <NavLink to="/settings/llm" className="m-settings-row">
          <span>
            <strong>LLM</strong>
            <small>{settings?.chat.model ? `채팅 ${settings.chat.model} · 임베딩 ${settings.embedding.model ?? '–'}` : '모델이 연결되지 않았어요'}</small>
          </span>
          <Icon name="chevronRight" size={18} />
        </NavLink>
        <NavLink to="/settings/search" className="m-settings-row">
          <span>
            <strong>검색</strong>
            <small>Qdrant 하이브리드 검색 · 색인 상태</small>
          </span>
          <Icon name="chevronRight" size={18} />
        </NavLink>
        <NavLink to="/settings/memory" className="m-settings-row">
          <span>
            <strong>메모리</strong>
            <small>Agent가 기억하는 내용 확인 · 삭제</small>
          </span>
          <Icon name="chevronRight" size={18} />
        </NavLink>
        <div className="m-settings-row disabled">
          <span>
            <strong>팀·초대</strong>
            <small>데스크톱에서 설정하세요</small>
          </span>
        </div>
        <div className="m-settings-row disabled">
          <span>
            <strong>알림</strong>
            <small>준비 중</small>
          </span>
        </div>
      </Card>
      <GeneralSettings />
    </div>
  );
}

export function SettingsPage() {
  const bp = useBreakpoint();
  const { tab = 'general' } = useParams();

  if (bp === 'mobile') return tab === 'llm' ? <LlmSettingsPanel mobile /> : tab === 'search' ? <SearchSettingsPanel mobile /> : tab === 'memory' ? <MemorySettingsPanel mobile /> : <MobileSettings />;

  return (
    <div className="settings-page">
      {tab === 'llm' ? (
        <LlmSettingsPanel tabs={<SettingsTabs />} />
      ) : tab === 'search' ? (
        <SearchSettingsPanel tabs={<SettingsTabs />} />
      ) : tab === 'memory' ? (
        <MemorySettingsPanel tabs={<SettingsTabs />} />
      ) : (
        <>
          <div className="page-title">
            <div>
              <h1>설정</h1>
              <p>내 계정과 워크스페이스 설정</p>
            </div>
          </div>
          <SettingsTabs />
          {tab === 'team' ? <ComingSoon title="팀·초대" /> : tab === 'notifications' ? <ComingSoon title="알림" /> : <GeneralSettings />}
        </>
      )}
    </div>
  );
}

function SettingsTabs() {
  return (
    <nav className="tabs settings-tabs" aria-label="설정 탭">
      {TABS.map((t) => (
        <NavLink key={t.key} to={t.to} end className={({ isActive }) => (isActive ? 'active' : '')}>
          {t.label}
        </NavLink>
      ))}
    </nav>
  );
}
