import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Project } from '../../api/types';
import { useApp } from '../../store/AppContext';
import { Icon, Overlay, ROLE_LABEL, SearchInput, useClickOutside } from '../ui';
import './project.css';

export function ProjectMark({ project, size = 24 }: { project: Pick<Project, 'mark' | 'color'>; size?: number }) {
  return (
    <span className="project-mark" style={{ width: size, height: size, background: project.color, fontSize: size * 0.5 }}>
      {project.mark}
    </span>
  );
}

/** Search + recent/all list + "new project". Shared by the dropdown and the mobile bottom sheet. */
function ProjectPicker({ onPick, onNew, autoFocus, mobile }: { onPick: () => void; onNew: () => void; autoFocus?: boolean; mobile?: boolean }) {
  const { projects, project, switchProject, myRoleIn, allMembers } = useApp();
  const [q, setQ] = useState('');
  const memberCount = (pid: string) => allMembers.filter((m) => m.projectId === pid && m.userId).length;

  const { recent, rest } = useMemo(() => {
    const filtered = projects.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()));
    if (mobile || q) return { recent: filtered, rest: [] as Project[] };
    const sorted = [...filtered].filter((p) => p.lastOpenedAt).sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
    const recent = sorted.slice(0, 3);
    return { recent, rest: filtered.filter((p) => !recent.includes(p)) };
  }, [projects, q, mobile]);

  const item = (p: Project) => {
    const role = myRoleIn(p.id);
    const selected = p.id === project?.id;
    return (
      <li key={p.id}>
        <button
          type="button"
          className={`pp-item ${selected ? 'selected' : ''}`}
          onClick={() => {
            switchProject(p.id);
            onPick();
          }}
        >
          <ProjectMark project={p} size={mobile ? 32 : 24} />
          <span className="pp-text">
            <span className="pp-name">{p.name}</span>
            <span className="pp-meta">
              Task {p.stats.total} · {memberCount(p.id)}명{mobile && role ? ` · ${ROLE_LABEL[role]}` : ''}
            </span>
          </span>
          {selected ? <Icon name="check" size={18} className="pp-check" /> : !mobile && role && <span className="pp-role">{ROLE_LABEL[role]}</span>}
        </button>
      </li>
    );
  };

  return (
    <div className="pp">
      <div className="pp-search">
        <SearchInput placeholder="프로젝트 검색" value={q} onChange={(e) => setQ(e.target.value)} autoFocus={autoFocus} />
      </div>
      <div className="pp-scroll">
        {!mobile && !q && <div className="pp-section">최근</div>}
        <ul className="pp-list">{recent.map(item)}</ul>
        {rest.length > 0 && (
          <>
            <div className="pp-section">전체 프로젝트</div>
            <ul className="pp-list">{rest.map(item)}</ul>
          </>
        )}
        {recent.length + rest.length === 0 && <p className="pp-empty">검색 결과가 없어요</p>}
      </div>
      <button type="button" className={`pp-new ${mobile ? 'pp-new-mobile' : ''}`} onClick={onNew}>
        {!mobile && (
          <span className="pp-new-icon">
            <Icon name="plus" size={16} />
          </span>
        )}
        {mobile ? '+ 새 프로젝트 만들기' : '새 프로젝트 만들기'}
      </button>
    </div>
  );
}

/** Sidebar switcher. `compact` = icon-only sidebar on tablet. */
export function ProjectSwitcher({ compact }: { compact?: boolean }) {
  const { project, allMembers } = useApp();
  const [open, setOpen] = useState(false);
  const ref = useClickOutside<HTMLDivElement>(open, () => setOpen(false));
  const navigate = useNavigate();
  if (!project) return null;
  const count = allMembers.filter((m) => m.projectId === project.id && m.userId).length;

  return (
    <div className={`ps ${compact ? 'ps-compact' : ''}`} ref={ref}>
      <button type="button" className={`ps-trigger ${open ? 'open' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="listbox" title={project.name}>
        <ProjectMark project={project} size={24} />
        {!compact && (
          <>
            <span className="ps-text">
              <span className="ps-name">{project.name}</span>
              <span className="ps-meta">
                Task {project.stats.total} · 팀원 {count}
              </span>
            </span>
            <Icon name={open ? 'chevronUp' : 'chevronDown'} size={16} className="ps-chevron" />
          </>
        )}
      </button>
      {open && (
        <div className="ps-pop">
          <ProjectPicker
            autoFocus
            onPick={() => setOpen(false)}
            onNew={() => {
              setOpen(false);
              navigate('/projects/new');
            }}
          />
        </div>
      )}
    </div>
  );
}

/** Mobile top bar trigger + bottom sheet. */
export function MobileProjectSwitcher() {
  const { project } = useApp();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  if (!project) return null;
  return (
    <>
      <button type="button" className="mps-trigger" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <ProjectMark project={project} size={22} />
        <span className="mps-name">{project.name}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <Overlay onClose={() => setOpen(false)} className="sheet-overlay">
          <div className="sheet" role="dialog" aria-label="프로젝트 선택">
            <span className="sheet-handle" />
            <h2 className="sheet-title">프로젝트 선택</h2>
            <ProjectPicker
              mobile
              onPick={() => setOpen(false)}
              onNew={() => {
                setOpen(false);
                navigate('/projects/new');
              }}
            />
          </div>
        </Overlay>
      )}
    </>
  );
}
