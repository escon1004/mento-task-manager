import { useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { DashboardData, ProjectStats, Task } from '../api/types';
import { Avatar, Button, Card, PageTitle, ProgressBar, StatusBadge } from '../components/ui';
import { taskTone } from '../components/task/TaskParts';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { checkCount, delayDays, mmdd, progressOf } from '../lib/format';
import { useApp } from '../store/AppContext';
import './pages.css';

/** Numbers come from the server (GET /projects/{id}/overview); tasks are the loaded ones so checklist edits show at once. */
function useDashboard() {
  const { project, tasks, tasksProjectId, members, userById } = useApp();
  const [data, setData] = useState<DashboardData | null>(null);
  // refetch when a task changes status or due date (counts are server-side)
  const sig = tasks.map((t) => `${t.id}:${t.status}:${t.end}:${t.delayedEnd ?? ''}`).join('|');
  useEffect(() => {
    if (!project || tasksProjectId !== project.id) return;
    let live = true;
    api
      .getDashboard(project.id)
      .then((d) => live && setData(d))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [project, tasksProjectId, sig]);
  const stats: ProjectStats = data?.stats ?? project?.stats ?? { total: 0, done: 0, progress: 0, review: 0, todo: 0, dueThisWeek: 0, dueToday: 0, delayed: 0 };
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const upcoming = (data?.upcomingTaskIds ?? []).map((id) => byId.get(id)).filter((t): t is Task => !!t);
  const team = members
    .filter((m) => m.userId && m.role !== 'viewer')
    .map((m) => ({ user: userById(m.userId)!, pct: m.weeklyProgress ?? 0 }))
    .filter((x) => x.user);
  return { project, stats, weekLabel: data?.weekLabel ?? '', delayed: stats.delayed, upcoming, team };
}

function Donut({ done, progress, todo }: { done: number; progress: number; todo: number }) {
  const total = done + progress + todo || 1;
  const r = 60;
  const c = 2 * Math.PI * r;
  const seg = (v: number) => (v / total) * c;
  const pct = Math.round((done / total) * 100);
  return (
    <div className="donut">
      <svg viewBox="0 0 160 160" width="160" height="160" role="img" aria-label={`완료 ${pct}%`}>
        <circle cx="80" cy="80" r={r} fill="none" stroke="#F1F2F4" strokeWidth="18" />
        <circle cx="80" cy="80" r={r} fill="none" stroke="#A5B4FC" strokeWidth="18" strokeDasharray={`${seg(done) + seg(progress)} ${c}`} transform="rotate(-90 80 80)" />
        <circle cx="80" cy="80" r={r} fill="none" stroke="#6366F1" strokeWidth="18" strokeDasharray={`${seg(done)} ${c}`} transform="rotate(-90 80 80)" />
      </svg>
      <div className="donut-label">
        <strong>{pct}%</strong>
        <span>완료</span>
      </div>
    </div>
  );
}

function DueCell({ t }: { t: Task }) {
  const late = delayDays(t);
  return late ? (
    <span className="text-danger">
      {mmdd(t.end)} · D+{late}
    </span>
  ) : (
    <>{mmdd(t.end)}</>
  );
}

export function DashboardPage() {
  const bp = useBreakpoint();
  return bp === 'mobile' ? <MobileDashboard /> : <DesktopDashboard />;
}

function DesktopDashboard() {
  const navigate = useNavigate();
  const { userById } = useApp();
  const { project, stats: s, weekLabel, delayed, upcoming, team } = useDashboard();
  if (!project) return null;
  const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;

  return (
    <div className="dashboard">
      <PageTitle title="대시보드" description={weekLabel ? `${project.name} · ${weekLabel}` : project.name} actions={<Button icon="plus" onClick={() => navigate('/kanban')}>새 Task</Button>} />

      <div className="stat-grid">
        <Card className="stat-card">
          <span className="stat-label">전체 Task</span>
          <strong className="stat-value">{s.total}</strong>
          <span className="stat-sub">
            완료 {s.done} · {pct}%
          </span>
        </Card>
        <Card className="stat-card">
          <span className="stat-label">진행중</span>
          <strong className="stat-value">{s.progress}</strong>
          <span className="stat-sub">검토 대기 {s.review}</span>
        </Card>
        <Card className="stat-card">
          <span className="stat-label">이번 주 마감</span>
          <strong className="stat-value">{s.dueThisWeek}</strong>
          <span className={`stat-sub ${s.dueToday ? 'warn' : ''}`}>오늘 마감 {s.dueToday}건</span>
        </Card>
        <Card className={`stat-card ${delayed ? 'alert' : ''}`}>
          <span className="stat-label">지연</span>
          <strong className={`stat-value ${delayed ? 'text-danger' : ''}`}>{delayed}</strong>
          <span className={`stat-sub ${delayed ? 'danger' : ''}`}>{delayed ? '확인 필요' : '일정대로 진행 중'}</span>
        </Card>
      </div>

      <div className="dash-row">
        <Card className="panel team-panel">
          <div className="panel-head">
            <h2 className="panel-title">팀원별 진행률</h2>
            <span className="muted small">이번 주</span>
          </div>
          <ul className="team-progress">
            {team.map(({ user, pct }) => (
              <li key={user.id}>
                <Avatar user={user} size={24} />
                <span className="tp-name">
                  {user.name}
                  <small>{user.job}</small>
                </span>
                <ProgressBar value={pct} color={user.color} height={8} />
                <span className="tp-pct">{pct}%</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="panel project-panel">
          <h2 className="panel-title">프로젝트 진행률</h2>
          <p className="muted small">{project.name}</p>
          <Donut done={s.done} progress={s.progress} todo={s.todo} />
          <div className="legend">
            <span>
              <i style={{ background: '#6366F1' }} />
              완료 {s.done}
            </span>
            <span>
              <i style={{ background: '#A5B4FC' }} />
              진행중 {s.progress}
            </span>
            <span>
              <i style={{ background: '#E5E7EB' }} />
              할 일 {s.todo}
            </span>
          </div>
        </Card>
      </div>

      <Card className="panel table-panel">
        <div className="panel-head">
          <h2 className="panel-title">마감 임박 Task</h2>
          <button type="button" className="link-btn" onClick={() => navigate('/kanban')}>
            칸반에서 보기 →
          </button>
        </div>
        <table className="data-table">
          <thead>
            <tr>
              <th>Task</th>
              <th>담당자</th>
              <th>체크리스트</th>
              <th>마감</th>
              <th>상태</th>
            </tr>
          </thead>
          <tbody>
            {upcoming.map((t) => {
              const u = userById(t.assigneeId);
              const late = delayDays(t) > 0;
              return (
                <tr key={t.id} onClick={() => navigate(`/kanban/task/${t.id}`)}>
                  <td className="strong">{t.title}</td>
                  <td>
                    <span className="person">
                      <Avatar user={u} size={20} /> {u?.name}
                    </span>
                  </td>
                  <td>
                    <span className="cl-cell">
                      <ProgressBar value={progressOf(t)} tone={taskTone(t)} height={4} />
                      <span>{checkCount(t)}</span>
                    </span>
                  </td>
                  <td>
                    <DueCell t={t} />
                  </td>
                  <td>{late ? <StatusBadge status="delayed" /> : <StatusBadge status={t.status} />}</td>
                </tr>
              );
            })}
            {upcoming.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  마감 임박 Task가 없어요
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

function MobileDashboard() {
  const navigate = useNavigate();
  const { userById } = useApp();
  const { project, stats: s, weekLabel, delayed, upcoming, team } = useDashboard();
  if (!project) return null;
  return (
    <div className="m-dashboard">
      <div className="m-page-title">
        <div>
          <h1>대시보드</h1>
          <p>{weekLabel}</p>
        </div>
      </div>
      <div className="m-stat-grid">
        <Card className="m-stat">
          <span>전체 Task</span>
          <strong>{s.total}</strong>
        </Card>
        <Card className="m-stat">
          <span>진행중</span>
          <strong>{s.progress}</strong>
        </Card>
        <Card className="m-stat">
          <span>이번 주 마감</span>
          <strong>{s.dueThisWeek}</strong>
        </Card>
        <Card className={`m-stat ${delayed ? 'alert' : ''}`}>
          <span>지연</span>
          <strong className={delayed ? 'text-danger' : ''}>{delayed}</strong>
        </Card>
      </div>

      <div className="m-section-head">
        <h2>마감 임박</h2>
        <button type="button" className="link-btn" onClick={() => navigate('/kanban')}>
          전체 →
        </button>
      </div>
      <div className="m-due-list">
        {upcoming
          .map((t) => {
            const late = delayDays(t);
            return (
              <Card key={t.id} className={`m-due ${late ? 'alert' : ''}`} onClick={() => navigate(`/kanban/task/${t.id}`)}>
                <div>
                  <strong>{t.title}</strong>
                  <span className="muted">
                    {userById(t.assigneeId)?.name} · ☑ {checkCount(t)} · {late ? <span className="text-danger">D+{late}</span> : mmdd(t.end)}
                  </span>
                </div>
                {late ? <StatusBadge status="delayed" /> : <StatusBadge status={t.status} />}
              </Card>
            );
          })}
      </div>

      <div className="m-section-head">
        <h2>팀원별 진행률</h2>
      </div>
      <Card className="m-team">
        {team.map(({ user, pct }) => (
          <div key={user.id} className="m-team-row">
            <Avatar user={user} size={18} />
            <span className="m-team-name">{user.name}</span>
            <ProgressBar value={pct} color={user.color} height={6} />
            <span className="tp-pct">{pct}%</span>
          </div>
        ))}
      </Card>
    </div>
  );
}
