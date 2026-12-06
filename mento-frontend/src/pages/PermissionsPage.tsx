import { Fragment, useEffect, useMemo, useState } from 'react';
import { api, permissionDefs } from '../api/client';
import type { PermissionMatrix, Role } from '../api/types';
import { Button, Card, PageTitle, PermissionToggle, RoleBadge, ROLE_LABEL, ROLES } from '../components/ui';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { useApp } from '../store/AppContext';
import './pages.css';

const ROLE_DESC: Record<Role, (invited: number) => string> = {
  admin: () => '모든 권한 · 변경 불가',
  manager: () => '일정·Task 전체 관리',
  member: (inv) => `담당 Task 작업${inv ? ` · 초대 대기 ${inv}` : ''}`,
  viewer: () => '조회만 가능 · 외부 협력자',
};

export function PermissionsPage() {
  const bp = useBreakpoint();
  const { project, members } = useApp();
  const [saved, setSaved] = useState<PermissionMatrix | null>(null);
  const [draft, setDraft] = useState<PermissionMatrix | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');

  useEffect(() => {
    if (!project) return;
    setSaved(null);
    api.getPermissions(project.id).then((m) => {
      setSaved(m);
      setDraft(structuredClone(m));
    });
  }, [project]);

  const changed = useMemo(() => {
    const set = new Set<string>();
    if (!saved || !draft) return set;
    for (const p of permissionDefs) for (const r of ROLES) if (saved[p.id][r] !== draft[p.id][r]) set.add(`${p.id}:${r}`);
    return set;
  }, [saved, draft]);

  if (!project || !draft || !saved) return null;

  // invited people count toward their role (they get it on accepting)
  const count = (r: Role) => members.filter((m) => m.role === r).length;
  const invitedMembers = members.filter((m) => m.role === 'member' && m.status.kind === 'invited').length;
  const groups = [...new Set(permissionDefs.map((p) => p.group))];

  const toggle = (pid: string, r: Role, v: boolean) => setDraft((d) => (d ? { ...d, [pid]: { ...d[pid], [r]: v } } : d));
  const save = async () => {
    setSaving(true);
    const m = await api.savePermissions(project.id, structuredClone(draft));
    setSaved(m);
    setDraft(structuredClone(m));
    setSaving(false);
    setToast(`권한 ${changed.size}건을 저장했어요`);
    window.setTimeout(() => setToast(''), 2200);
  };

  return (
    <div className={`permissions ${bp === 'mobile' ? 'is-mobile' : ''}`}>
      {bp === 'mobile' ? (
        <div className="m-page-title">
          <div>
            <h1>권한 관리</h1>
            <p>데스크톱에서 편집하기를 권장해요</p>
          </div>
        </div>
      ) : (
        <PageTitle
          title="권한 관리"
          description={`${project.name} · 역할별 권한은 프로젝트마다 따로 설정됩니다`}
          actions={
            <>
              <Button variant="secondary" icon="plus">
                역할 추가
              </Button>
              <span className="save-wrap">
                <Button onClick={save} disabled={!changed.size || saving}>
                  {saving ? '저장 중...' : '변경사항 저장'}
                </Button>
                {changed.size > 0 && <span className="dirty-dot" aria-label={`저장 안 된 변경 ${changed.size}건`} />}
              </span>
            </>
          }
        />
      )}

      <div className="role-cards">
        {ROLES.map((r) => (
          <Card key={r} className="role-card">
            <div className="role-card-top">
              <RoleBadge role={r} />
              <strong>{count(r)}명</strong>
            </div>
            <p>{ROLE_DESC[r](invitedMembers)}</p>
          </Card>
        ))}
      </div>

      <Card className="perm-table-wrap">
        <table className="perm-table">
          <thead>
            <tr>
              <th className="left">권한</th>
              {ROLES.map((r) => (
                <th key={r}>
                  {ROLE_LABEL[r]}
                  <small>{r === 'admin' ? '고정' : `${count(r)}명`}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g}>
                <tr className="perm-group">
                  <td colSpan={5}>{g}</td>
                </tr>
                {permissionDefs
                  .filter((p) => p.group === g)
                  .map((p) => {
                    const rowChanged = ROLES.some((r) => changed.has(`${p.id}:${r}`));
                    return (
                      <tr key={p.id}>
                        <td className="left perm-name">
                          {p.label}
                          {rowChanged && <span className="changed-pill">변경됨</span>}
                        </td>
                        {ROLES.map((r) => (
                          <td key={r}>
                            <PermissionToggle
                              label={`${p.label} · ${ROLE_LABEL[r]}`}
                              on={draft[p.id][r]}
                              locked={r === 'admin'}
                              changed={changed.has(`${p.id}:${r}`)}
                              onChange={(v) => toggle(p.id, r, v)}
                            />
                          </td>
                        ))}
                      </tr>
                    );
                  })}
              </Fragment>
            ))}
          </tbody>
        </table>
      </Card>

      {bp === 'mobile' && changed.size > 0 && (
        <div className="m-save-bar">
          <span>저장 안 된 변경 {changed.size}건</span>
          <Button onClick={save} disabled={saving}>
            저장
          </Button>
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
