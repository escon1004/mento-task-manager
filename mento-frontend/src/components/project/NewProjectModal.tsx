import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Role } from '../../api/types';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { useApp } from '../../store/AppContext';
import { Avatar, Button, Icon, Overlay, RoleBadge, SearchInput } from '../ui';
import { ProjectMark } from './ProjectSwitcher';
import './modal.css';

const COLORS = ['#6366F1', '#0EA5E9', '#10B981', '#F59E0B', '#EC4899', '#8B5CF6'];

export function NewProjectModal() {
  const navigate = useNavigate();
  const bp = useBreakpoint();
  const { me, users, createProject } = useApp();
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [start, setStart] = useState('2026-12-14');
  const [end, setEnd] = useState('2027-02-26');
  const [color, setColor] = useState(COLORS[1]);
  const [q, setQ] = useState('');
  const [team, setTeam] = useState<{ userId: string; role: Role }[]>(() => [
    { userId: 'u1', role: 'admin' },
    { userId: 'u2', role: 'manager' },
    { userId: 'u3', role: 'member' },
  ]);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);

  const close = () => navigate(-1);
  const inTeam = (id: string) => team.some((t) => t.userId === id);
  const add = (id: string) => !inTeam(id) && setTeam((t) => [...t, { userId: id, role: 'member' }]);
  const suggestions = useMemo(() => users.filter((u) => !inTeam(u.id)).slice(0, q ? 6 : 2), [users, team, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const results = q ? users.filter((u) => !inTeam(u.id) && (u.name + u.email).toLowerCase().includes(q.toLowerCase())) : [];
  const nameError = touched && !name.trim() ? '프로젝트 이름을 입력하세요' : '';
  const dateError = start && end && start > end ? '종료일이 시작일보다 빨라요' : '';

  const submit = async () => {
    setTouched(true);
    if (!name.trim() || dateError) return;
    setBusy(true);
    await createProject({ name: name.trim(), description: desc, start, end, color, members: team });
    setBusy(false);
    navigate('/dashboard', { replace: true });
  };

  return (
    <Overlay onClose={close} className={bp === 'mobile' ? 'modal-overlay-mobile' : ''}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="np-title">
        <header className="modal-head">
          <h2 id="np-title">새 프로젝트</h2>
          <button type="button" className="btn btn-icon" onClick={close} aria-label="닫기">
            <Icon name="close" size={20} />
          </button>
        </header>
        <div className="modal-body">
          <label className="np-field">
            <span className="np-label">
              프로젝트 이름 <em>*</em>
            </span>
            <input className={`np-input ${nameError ? 'error' : ''}`} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => setTouched(true)} placeholder="예: 결제 시스템 고도화" autoFocus />
            {nameError && <span className="field-error">{nameError}</span>}
          </label>
          <label className="np-field">
            <span className="np-label">설명</span>
            <textarea className="np-input np-textarea" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="프로젝트 목표를 간단히 적어주세요" />
          </label>
          <div className="np-field">
            <span className="np-label">기간</span>
            <div className="np-dates">
              <input type="date" className="np-input" value={start} onChange={(e) => setStart(e.target.value)} aria-label="시작일" />
              <span className="muted">–</span>
              <input type="date" className="np-input" value={end} onChange={(e) => setEnd(e.target.value)} aria-label="종료일" />
            </div>
            {dateError && <span className="field-error">{dateError}</span>}
          </div>
          <div className="np-field">
            <span className="np-label">색상</span>
            <div className="np-colors">
              {COLORS.map((c) => (
                <button key={c} type="button" className={`np-color ${c === color ? 'on' : ''}`} style={{ background: c, color: c }} onClick={() => setColor(c)} aria-label={`색상 ${c}`} aria-pressed={c === color} />
              ))}
              <span className="np-preview">
                <ProjectMark project={{ mark: name.trim()[0] ?? '?', color }} size={24} />
                메뉴에 이렇게 보여요
              </span>
            </div>
          </div>
          <div className="np-field">
            <div className="np-label-row">
              <span className="np-label">팀원 할당</span>
              <span className="muted small">역할은 나중에 권한 관리에서 바꿀 수 있어요</span>
            </div>
            <div className="np-search">
              <SearchInput placeholder="이름 또는 이메일로 팀원 검색" value={q} onChange={(e) => setQ(e.target.value)} />
              {results.length > 0 && (
                <ul className="select-menu left np-results">
                  {results.map((u) => (
                    <li key={u.id}>
                      <button
                        type="button"
                        onClick={() => {
                          add(u.id);
                          setQ('');
                        }}
                      >
                        <span className="person">
                          <Avatar user={u} size={20} /> {u.name} <small className="muted">{u.email}</small>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <ul className="np-team">
              {team.map((t) => {
                const u = users.find((x) => x.id === t.userId)!;
                const isMe = u.id === me?.id;
                return (
                  <li key={t.userId}>
                    <Avatar user={u} size={28} />
                    <span className="np-person">
                      <strong>
                        {u.name} {isMe && <em>나</em>}
                      </strong>
                      <small>{u.email}</small>
                    </span>
                    <RoleBadge role={t.role} align="right" onChange={isMe ? undefined : (r) => setTeam((ts) => ts.map((x) => (x.userId === t.userId ? { ...x, role: r } : x)))} />
                    {isMe ? (
                      <span className="np-x-spacer" />
                    ) : (
                      <button type="button" className="np-x" onClick={() => setTeam((ts) => ts.filter((x) => x.userId !== t.userId))} aria-label={`${u.name} 제외`}>
                        <Icon name="close" size={14} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {suggestions.length > 0 && !q && (
              <div className="np-suggest">
                <span className="muted small">추천</span>
                {suggestions.map((u) => (
                  <button key={u.id} type="button" className="np-chip" onClick={() => add(u.id)}>
                    <Avatar user={u} size={14} /> {u.name} +
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <footer className="modal-foot">
          <Button variant="secondary" onClick={close}>
            취소
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? '만드는 중...' : '프로젝트 만들기'}
          </Button>
        </footer>
      </div>
    </Overlay>
  );
}
