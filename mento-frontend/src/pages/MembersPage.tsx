import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { OVERLOAD_THRESHOLD, type ProjectMember, type Role, type User, type WeeklySchedule } from '../api/types';
import { Avatar, Button, Card, Icon, PageTitle, ProgressBar, RoleBadge, ROLE_LABEL, ROLES, SearchInput, Select, StatusBadge } from '../components/ui';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { mmdd } from '../lib/format';
import { useApp } from '../store/AppContext';
import './pages.css';

type Tab = 'project' | 'all';
const OVERLOAD = OVERLOAD_THRESHOLD;

function statusBadge(m: ProjectMember) {
  if (m.status.kind === 'invited') return <StatusBadge status="invited">초대 대기</StatusBadge>;
  if (m.status.kind === 'vacation') return <StatusBadge status="vacation">휴가 ~{mmdd(m.status.until)}</StatusBadge>;
  return <StatusBadge status="active">활동중</StatusBadge>;
}

function useMembers() {
  const { members, users, userById, allMembers } = useApp();
  const [tab, setTab] = useState<Tab>('project');
  const [q, setQ] = useState('');
  const [role, setRole] = useState<'all' | Role>('all');
  const match = (name: string, email: string) => (name + email).toLowerCase().includes(q.toLowerCase());
  const rows = useMemo(
    () => members.filter((m) => (role === 'all' || m.role === role) && match(userById(m.userId)?.name ?? '', m.email)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [members, role, q, userById],
  );
  const everyone = useMemo(() => users.filter((u) => match(u.name, u.email)), [users, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const projectCount = (u: User) => allMembers.filter((m) => m.userId === u.id).length;
  const activeCount = members.filter((m) => m.userId).length;
  const invited = members.filter((m) => m.status.kind === 'invited').length;
  return { tab, setTab, q, setQ, role, setRole, rows, everyone, projectCount, activeCount, invited, users };
}

function Tabs({ tab, setTab, projectN, allN }: { tab: Tab; setTab: (t: Tab) => void; projectN: number; allN: number }) {
  return (
    <div className="tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === 'project'} className={tab === 'project' ? 'active' : ''} onClick={() => setTab('project')}>
        프로젝트 멤버 <span>{projectN}</span>
      </button>
      <button type="button" role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>
        전체 팀원 <span>{allN}</span>
      </button>
    </div>
  );
}

function Schedule({ schedule }: { schedule: WeeklySchedule | null }) {
  const { userById } = useApp();
  if (!schedule) return null;
  return (
    <Card className="panel schedule">
      <div className="panel-head">
        <h2 className="panel-title">이번 주 팀원 일정</h2>
        <div className="legend small">
          <span>
            <i style={{ background: '#E0E7FF' }} />
            1–3건
          </span>
          <span>
            <i style={{ background: '#FEE2E2' }} />
            4건 이상
          </span>
          <span>
            <i style={{ background: '#F3F4F6' }} />
            휴가
          </span>
        </div>
      </div>
      <div className="schedule-grid" style={{ gridTemplateColumns: `140px repeat(${schedule.days.length}, 1fr)` }}>
        <span className="sg-head left">팀원</span>
        {schedule.days.map((d) => (
          <span key={d} className="sg-head">
            {d}
          </span>
        ))}
        {schedule.rows.map((r) => {
          const u = userById(r.userId);
          const cells: JSX.Element[] = [];
          for (let i = 0; i < r.cells.length; i++) {
            const c = r.cells[i];
            if (c.vacation) {
              let span = 1;
              while (r.cells[i + span]?.vacation) span++;
              cells.push(
                <span key={i} className="sg-cell vacation" style={{ gridColumn: `span ${span}` }}>
                  휴가
                </span>,
              );
              i += span - 1;
            } else if (c.count == null) {
              cells.push(
                <span key={i} className="sg-cell empty">
                  –
                </span>,
              );
            } else {
              cells.push(
                <span key={i} className={`sg-cell ${c.count >= 4 ? 'heavy' : ''}`}>
                  {c.count}건
                </span>,
              );
            }
          }
          return [
            <span key={r.userId} className="sg-name">
              <Avatar user={u} size={14} /> {u?.name}
            </span>,
            ...cells,
          ];
        })}
      </div>
    </Card>
  );
}

export function MembersPage() {
  const bp = useBreakpoint();
  const { project } = useApp();
  const [schedule, setSchedule] = useState<WeeklySchedule | null>(null);
  useEffect(() => {
    if (project) api.getWeeklySchedule(project.id).then(setSchedule);
  }, [project]);
  return bp === 'mobile' ? <MobileMembers schedule={schedule} /> : <DesktopMembers schedule={schedule} />;
}

function DesktopMembers({ schedule }: { schedule: WeeklySchedule | null }) {
  const navigate = useNavigate();
  const { project, userById, changeRole } = useApp();
  const s = useMembers();
  if (!project) return null;
  return (
    <div className="members">
      <PageTitle title="팀원 관리" description={`${project.name} · 멤버 ${s.activeCount}명 · 초대 대기 ${s.invited}명`} actions={<Button icon="plus">팀원 추가</Button>} />
      <Tabs tab={s.tab} setTab={s.setTab} projectN={s.activeCount} allN={s.users.length} />
      <div className="members-toolbar">
        <SearchInput placeholder="이름, 이메일 검색" value={s.q} onChange={(e) => s.setQ(e.target.value)} className="members-search" />
        {s.tab === 'project' && (
          <Select<'all' | Role>
            value={s.role}
            onChange={s.setRole}
            options={[{ value: 'all', label: '모든 역할' }, ...ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))]}
            render={(label) => (
              <button type="button" className="chip-btn square">
                {label} <span className="caret">▾</span>
              </button>
            )}
          />
        )}
        <span style={{ flex: 1 }} />
        <button type="button" className="link-btn" onClick={() => navigate('/permissions')}>
          역할별 권한 보기 →
        </button>
      </div>

      {s.tab === 'project' ? (
        <Card className="table-panel">
          <table className="data-table members-table">
            <thead>
              <tr>
                <th>이름</th>
                <th>직무</th>
                <th>프로젝트 역할</th>
                <th>진행중 Task</th>
                <th>상태</th>
                <th aria-label="동작" />
              </tr>
            </thead>
            <tbody>
              {s.rows.map((m) => {
                const u = userById(m.userId);
                const invited = m.status.kind === 'invited';
                const n = m.activeTaskCount ?? 0;
                return (
                  <tr key={m.email}>
                    <td>
                      <span className="person-2">
                        <Avatar user={u} size={28} pending={invited} />
                        <span>
                          <strong>{u?.name ?? m.email}</strong>
                          <small>{invited && m.status.kind === 'invited' ? `초대 메일 발송 · ${mmdd(m.status.sentAt)}` : m.email}</small>
                        </span>
                      </span>
                    </td>
                    <td>{u?.job ?? '–'}</td>
                    <td>
                      <RoleBadge role={m.role} onChange={(r) => changeRole(m.email, r)} />
                    </td>
                    <td>
                      {invited ? (
                        '–'
                      ) : (
                        <span className="load-cell">
                          <ProgressBar value={Math.min(100, (n / OVERLOAD) * 100)} tone={m.isOverloaded ? 'delayed' : 'default'} height={4} />
                          <span className={m.isOverloaded ? 'text-danger strong' : ''}>{n}건</span>
                        </span>
                      )}
                    </td>
                    <td>{statusBadge(m)}</td>
                    <td className="right">
                      {invited ? (
                        <button type="button" className="link-btn">
                          재전송
                        </button>
                      ) : (
                        <button type="button" className="btn btn-icon" aria-label={`${u?.name} 더보기`}>
                          <Icon name="more" size={18} strokeWidth={3} />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      ) : (
        <AllMembersTable users={s.everyone} projectCount={s.projectCount} />
      )}

      {s.tab === 'project' && <Schedule schedule={schedule} />}
    </div>
  );
}

function AllMembersTable({ users, projectCount }: { users: User[]; projectCount: (u: User) => number }) {
  const { members } = useApp();
  return (
    <Card className="table-panel">
      <table className="data-table members-table">
        <thead>
          <tr>
            <th>이름</th>
            <th>직무</th>
            <th>참여 프로젝트</th>
            <th>이 프로젝트</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => {
            const inProject = members.some((m) => m.userId === u.id);
            return (
              <tr key={u.id}>
                <td>
                  <span className="person-2">
                    <Avatar user={u} size={28} />
                    <span>
                      <strong>{u.name}</strong>
                      <small>{u.email}</small>
                    </span>
                  </span>
                </td>
                <td>{u.job}</td>
                <td>{projectCount(u)}개</td>
                <td>{inProject ? <StatusBadge status="active">참여중</StatusBadge> : <button type="button" className="link-btn">+ 할당</button>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

function MobileMembers({ schedule }: { schedule: WeeklySchedule | null }) {
  const { userById, changeRole } = useApp();
  const s = useMembers();
  const [showSchedule, setShowSchedule] = useState(false);
  return (
    <div className="m-members">
      <div className="m-page-title">
        <h1>팀원 관리</h1>
        <button type="button" className="btn btn-primary m-add-btn">
          + 추가
        </button>
      </div>
      <Tabs tab={s.tab} setTab={s.setTab} projectN={s.activeCount} allN={s.users.length} />
      <SearchInput placeholder="이름, 이메일 검색" value={s.q} onChange={(e) => s.setQ(e.target.value)} className="m-search" />
      <Card className="m-member-list">
        {s.tab === 'project'
          ? s.rows.map((m) => {
              const u = userById(m.userId);
              const invited = m.status.kind === 'invited';
              const n = m.activeTaskCount ?? 0;
              return (
                <div key={m.email} className="m-member">
                  <Avatar user={u} size={32} pending={invited} />
                  <div className="m-member-text">
                    <strong>{u?.name ?? m.email}</strong>
                    <span>
                      {invited ? (
                        <span className="warn">초대 대기 · 재전송</span>
                      ) : m.status.kind === 'vacation' ? (
                        `${u?.job} · 휴가 ~${mmdd(m.status.until)}`
                      ) : (
                        <>
                          {u?.job} · {m.isOverloaded ? <span className="text-danger strong">진행중 {n}건 (과부하)</span> : `진행중 ${n}건`}
                        </>
                      )}
                    </span>
                  </div>
                  <RoleBadge role={m.role} onChange={(r) => changeRole(m.email, r)} align="right" />
                </div>
              );
            })
          : s.everyone.map((u) => (
              <div key={u.id} className="m-member">
                <Avatar user={u} size={32} />
                <div className="m-member-text">
                  <strong>{u.name}</strong>
                  <span>
                    {u.job} · 프로젝트 {s.projectCount(u)}개
                  </span>
                </div>
              </div>
            ))}
      </Card>
      {s.tab === 'project' && (
        <>
          <button type="button" className="link-btn m-center-link" onClick={() => setShowSchedule((v) => !v)}>
            {showSchedule ? '팀원 일정 닫기 ↑' : '이번 주 팀원 일정 보기 →'}
          </button>
          {showSchedule && (
            <div className="m-schedule">
              <Schedule schedule={schedule} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
