import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, TODAY } from '../api/client';
import type { AgentMemory, AgentSettings, MemoryPage, MemoryScope } from '../api/types';
import { useAgent } from '../components/chat/AgentChat';
import { KIND_LABEL, SCOPE_LABEL } from '../components/chat/memoryLabels';
import { Button, Card, Icon, Overlay, SearchInput } from '../components/ui';
import { mmdd } from '../lib/format';
import { useApp } from '../store/AppContext';
import { useLlm } from '../store/LlmContext';

type Filter = 'all' | MemoryScope;
const UNDO_MS = 5000;

const TrashIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6" />
  </svg>
);

const day = (iso: string | null, today: string) => (!iso ? '–' : iso.slice(0, 10) === today ? '오늘' : mmdd(iso.slice(0, 10)));

function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={`toggle ${on ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(!on)}>
      <span className="knob" />
    </button>
  );
}

/** a mobile row that can be swiped left to delete */
function SwipeRow({ children, onDelete, disabled }: { children: ReactNode; onDelete: () => void; disabled: boolean }) {
  const [dx, setDx] = useState(0);
  const dxRef = useRef(0); // read on touchend: state may lag behind fast touchmoves
  const start = useRef<{ x: number; y: number } | null>(null);
  const move = (v: number) => {
    dxRef.current = v;
    setDx(v);
  };
  return (
    <li
      className="mem-m-row"
      style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: start.current ? 'none' : 'transform 0.18s ease' }}
      onTouchStart={(e) => {
        if (disabled) return;
        start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }}
      onTouchMove={(e) => {
        if (!start.current) return;
        const x = e.touches[0].clientX - start.current.x;
        const y = e.touches[0].clientY - start.current.y;
        if (Math.abs(y) > Math.abs(x)) return;
        move(Math.min(0, Math.max(-120, x)));
      }}
      onTouchEnd={() => {
        const del = dxRef.current < -80;
        start.current = null;
        move(0);
        if (del) onDelete();
      }}
    >
      {children}
    </li>
  );
}

export function MemorySettingsPanel({ mobile, tabs }: { mobile?: boolean; tabs?: ReactNode }) {
  const navigate = useNavigate();
  const { me, project } = useApp();
  const { isAdmin } = useLlm();
  const { openConversation } = useAgent();
  const today = TODAY;

  /* ---- 장기 메모리 switch (workspace setting) ---- */
  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [confirmOff, setConfirmOff] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  useEffect(() => {
    api.getAgentSettings().then((s) => {
      setSettings(s);
      setEnabled(s.memoryEnabled);
    });
  }, []);
  const dirty = !!settings && enabled !== settings.memoryEnabled;

  /* ---- memory list ---- */
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState<MemoryPage | null>(null);
  const [counts, setCounts] = useState<MemoryPage['counts']>({ all: 0, user: 0, project: 0 });
  const [loadingMore, setLoadingMore] = useState(false);
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const [rowError, setRowError] = useState('');
  /** deletions waiting out the 5s undo window: the DELETE is sent when it ends */
  const pendingDel = useRef(new Map<string, { item: AgentMemory; timer: number }>());
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const limit = mobile ? 6 : 20;
  const uid = me?.id ?? '';
  const pid = project?.id ?? '';
  const scope = filter === 'all' ? undefined : filter;
  const term = q.trim();

  const fetchFirst = useCallback(async () => {
    if (!uid || !pid) return;
    const res = term ? await api.searchMemories({ q: term, projectId: pid, scope, limit }, uid) : await api.listMemories({ projectId: pid, scope, limit }, uid);
    setPage(res);
    if (!term) setCounts(res.counts);
  }, [uid, pid, scope, term, limit]);

  // search is debounced; filters apply right away
  useEffect(() => {
    const t = window.setTimeout(fetchFirst, term ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [fetchFirst, term]);

  // send any DELETE still waiting when the page closes
  useEffect(() => {
    const map = pendingDel.current;
    return () => {
      map.forEach(({ item, timer }) => {
        window.clearTimeout(timer);
        api.deleteMemory(item.id, uid).catch(() => undefined);
      });
      map.clear();
    };
  }, [uid]);

  const more = async () => {
    if (!page?.nextCursor) return;
    setLoadingMore(true);
    const res = await api.listMemories({ projectId: pid, scope, cursor: page.nextCursor, limit }, uid);
    setPage({ ...res, items: [...page.items, ...res.items] });
    setLoadingMore(false);
  };

  const remove = (m: AgentMemory) => {
    if (!m.canDelete) return;
    setRowError('');
    setHidden((h) => new Set(h).add(m.id));
    setCounts((c) => ({ ...c, all: c.all - 1, [m.scope]: c[m.scope] - 1 }));
    const timer = window.setTimeout(async () => {
      pendingDel.current.delete(m.id);
      try {
        await api.deleteMemory(m.id, uid);
      } catch (e) {
        // server refused: put it back
        setHidden((h) => {
          const n = new Set(h);
          n.delete(m.id);
          return n;
        });
        setCounts((c) => ({ ...c, all: c.all + 1, [m.scope]: c[m.scope] + 1 }));
        setRowError((e as Error).message);
      }
    }, UNDO_MS);
    pendingDel.current.set(m.id, { item: m, timer });
    setToast({
      text: '기억을 지웠어요',
      undo: () => {
        const p = pendingDel.current.get(m.id);
        if (p) window.clearTimeout(p.timer);
        pendingDel.current.delete(m.id);
        setHidden((h) => {
          const n = new Set(h);
          n.delete(m.id);
          return n;
        });
        setCounts((c) => ({ ...c, all: c.all + 1, [m.scope]: c[m.scope] + 1 }));
        setToast(null);
      },
    });
  };
  // toast lives as long as the undo window
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), toast.undo ? UNDO_MS : 2600);
    return () => window.clearTimeout(t);
  }, [toast]);

  const openSource = async (conversationId: string) => {
    try {
      await openConversation(conversationId);
    } catch (e) {
      setToast({ text: (e as Error).message });
    }
  };

  const save = async () => {
    if (!settings || !me) return;
    setSaving(true);
    setSaveError('');
    try {
      const s = await api.saveAgentSettings({ memoryEnabled: enabled, baseUpdatedAt: settings.updatedAt }, { id: me.id, name: me.name }, isAdmin);
      setSettings(s);
      setEnabled(s.memoryEnabled);
      setToast({ text: s.memoryEnabled ? '장기 메모리를 켰어요' : '장기 메모리를 껐어요' });
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const items = useMemo(() => (page?.items ?? []).filter((m) => !hidden.has(m.id)), [page, hidden]);
  if (!settings) return null;

  const onToggle = (v: boolean) => (v ? setEnabled(true) : setConfirmOff(true));
  const saveBtn = (
    <span className="save-wrap">
      <Button onClick={save} disabled={!isAdmin || !dirty || saving} className={mobile ? 'llm-save-mobile' : ''}>
        {saving ? '저장 중...' : '변경사항 저장'}
      </Button>
      {dirty && isAdmin && <span className="dirty-dot" aria-label="저장 안 된 변경이 있어요" />}
    </span>
  );
  const deleteTitle = (m: AgentMemory) => (m.canDelete ? '기억 지우기' : '프로젝트 기억은 매니저 이상만 지울 수 있어요');
  // someone else's conversation: the server nulls id/title, so show plain text without the (possibly private) title
  const sourceLine = (m: AgentMemory) =>
    m.source.conversationId && m.source.conversationTitle ? (
      <button type="button" className="mem-source" onClick={() => openSource(m.source.conversationId!)} title="이 대화를 Agent에서 열기">
        출처 · '{m.source.conversationTitle}' 대화 · {mmdd(m.source.createdAt.slice(0, 10))}
      </button>
    ) : (
      <span className="mem-source plain">출처 · 팀원 대화 · {mmdd(m.source.createdAt.slice(0, 10))}</span>
    );
  const FILTERS: { value: Filter; label: string }[] = [
    { value: 'all', label: mobile ? '전체' : `전체 ${counts.all}` },
    { value: 'user', label: mobile ? '나만 보기' : `나만 보기 ${counts.user}` },
    { value: 'project', label: mobile ? '프로젝트' : `프로젝트 ${counts.project}` },
  ];
  const remaining = page?.nextCursor ? (filter === 'all' ? counts.all : counts[filter]) - (page?.items.length ?? 0) : 0;

  /* ---- cards ---- */
  const memoryCard = (
    <Card className="llm-card mem-switch">
      <header className="llm-card-head">
        <div>
          <h2>장기 메모리</h2>
          <p>{mobile ? '대화에서 선호 · 결정 · 사실을 기억해 참고해요' : 'Agent가 대화에서 선호 · 결정 · 반복되는 사실을 기억해 다음 답변에 참고해요'}</p>
          {mobile && <p className="mem-sub">180일 미사용 시 정리 · 관리자만 변경</p>}
        </div>
        <div className="llm-card-actions">
          {!mobile && <span className="llm-chip idle">관리자만 변경</span>}
          <Toggle on={enabled} onChange={onToggle} disabled={!isAdmin} label="장기 메모리" />
        </div>
      </header>
      {!mobile && (
        <ul className="mem-info">
          <li>쓰지 않은 기억은 180일 뒤 정리</li>
          <li>대화 기록은 90일 보관</li>
          <li>비밀번호 · API 키 · 개인정보는 기억하지 않아요</li>
        </ul>
      )}
      {!enabled && <p className="llm-warning mem-off">장기 메모리가 꺼져 있어요. 새 기억을 만들지 않고, 저장된 기억도 답변에 쓰지 않아요.</p>}
    </Card>
  );

  const deleteBtn = (m: AgentMemory) => (
    <button type="button" className="mem-del" onClick={() => remove(m)} disabled={!m.canDelete} aria-label={deleteTitle(m)} title={deleteTitle(m)}>
      <TrashIcon />
    </button>
  );

  const listCard = mobile ? (
    <Card className="llm-card mem-list">
      <header className="llm-card-head">
        <h2>기억 목록</h2>
        <span className="mem-count">{filter === 'all' ? counts.all : counts[filter]}개</span>
      </header>
      <div className="mem-chips" role="tablist" aria-label="기억 범위">
        {FILTERS.map((f) => (
          <button key={f.value} type="button" role="tab" aria-selected={filter === f.value} className={filter === f.value ? 'active' : ''} onClick={() => setFilter(f.value)}>
            {f.label}
          </button>
        ))}
      </div>
      {rowError && <p className="field-error">{rowError}</p>}
      <ul className="mem-m-list">
        {items.map((m) => (
          <SwipeRow key={m.id} onDelete={() => remove(m)} disabled={!m.canDelete}>
            <div className="mem-m-top">
              <span className={`mem-kind ${m.kind}`}>{KIND_LABEL[m.kind]}</span>
              <span className="mem-m-meta">
                {SCOPE_LABEL[m.scope]} · {day(m.lastUsedAt, today)}
              </span>
              {deleteBtn(m)}
            </div>
            <p className="mem-m-text">{m.text}</p>
          </SwipeRow>
        ))}
        {page && items.length === 0 && <li className="mem-empty">{term ? '맞는 기억이 없어요' : '아직 기억이 없어요'}</li>}
      </ul>
      {page?.nextCursor && (
        <button type="button" className="mem-more" onClick={more} disabled={loadingMore}>
          {loadingMore ? '불러오는 중…' : `더 보기 (${remaining})`}
        </button>
      )}
    </Card>
  ) : (
    <Card className="llm-card mem-list">
      <header className="llm-card-head">
        <h2>기억 목록</h2>
        <span className="muted small">{project?.name} · 내 기억 포함</span>
      </header>
      <div className="mem-toolbar">
        <div className="segmented srch-modes mem-filter" role="tablist" aria-label="기억 범위">
          {FILTERS.map((f) => (
            <button key={f.value} type="button" role="tab" aria-selected={filter === f.value} className={filter === f.value ? 'active' : ''} onClick={() => setFilter(f.value)}>
              {f.label}
            </button>
          ))}
        </div>
        <SearchInput className="mem-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="기억 검색" aria-label="기억 검색" />
      </div>
      {rowError && <p className="field-error">{rowError}</p>}
      <table className="mem-table">
        <thead>
          <tr>
            <th>내용</th>
            <th>범위</th>
            <th>마지막 사용</th>
            <th aria-label="동작" />
          </tr>
        </thead>
        <tbody>
          {items.map((m) => (
            <tr key={m.id}>
              <td>
                <div className="mem-cell">
                  <span className={`mem-kind ${m.kind}`}>{KIND_LABEL[m.kind]}</span>
                  <div>
                    <p className="mem-text">{m.text}</p>
                    {sourceLine(m)}
                  </div>
                </div>
              </td>
              <td>
                <span className={`mem-scope ${m.scope}`}>{SCOPE_LABEL[m.scope]}</span>
              </td>
              <td className="mem-date">{day(m.lastUsedAt, today)}</td>
              <td>{deleteBtn(m)}</td>
            </tr>
          ))}
          {page && items.length === 0 && (
            <tr>
              <td colSpan={4} className="mem-empty">
                {term ? `'${term}'에 맞는 기억이 없어요` : '아직 기억이 없어요'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {page?.nextCursor && (
        <button type="button" className="mem-more" onClick={more} disabled={loadingMore}>
          {loadingMore ? '불러오는 중…' : `더 보기 (${remaining})`}
        </button>
      )}
      <p className="mem-foot">프로젝트 기억은 이 프로젝트 멤버 모두의 Agent 답변에 쓰여요. 매니저 이상만 지울 수 있어요.</p>
    </Card>
  );

  const banner = !isAdmin && (
    <div className="llm-readonly">
      <Icon name="shield" size={14} /> 장기 메모리 설정은 관리자만 바꿀 수 있어요. 내 기억은 직접 지울 수 있어요.
    </div>
  );

  const dialogs = (
    <>
      {confirmOff && (
        <Overlay onClose={() => setConfirmOff(false)}>
          <div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="mem-off-title">
            <h2 id="mem-off-title">장기 메모리를 끌까요?</h2>
            <p>새 기억을 만들지 않고, 저장된 기억도 답변에 쓰지 않아요. 저장된 기억은 지워지지 않아요.</p>
            <p className="muted small">변경사항 저장을 눌러야 적용돼요.</p>
            <div className="confirm-actions">
              <Button variant="secondary" onClick={() => setConfirmOff(false)}>
                취소
              </Button>
              <Button
                onClick={() => {
                  setEnabled(false);
                  setConfirmOff(false);
                }}
              >
                끄기
              </Button>
            </div>
          </div>
        </Overlay>
      )}
      {toast && (
        <div className="toast mem-toast" role="status">
          {toast.text}
          {toast.undo && (
            <button type="button" onClick={toast.undo}>
              되돌리기
            </button>
          )}
        </div>
      )}
    </>
  );

  if (mobile) {
    return (
      <div className="m-llm">
        <header className="m-backbar">
          <button type="button" className="m-back" onClick={() => navigate('/settings')}>
            <Icon name="chevronLeft" size={20} /> 설정
          </button>
          <h1>메모리</h1>
          <span />
        </header>
        <div className="m-llm-body">
          {saveError && <p className="field-error">{saveError}</p>}
          {memoryCard}
          {listCard}
        </div>
        <footer className="m-llm-foot">{saveBtn}</footer>
        {dialogs}
      </div>
    );
  }

  return (
    <div className="llm-page mem-page">
      <div className="page-title">
        <div>
          <h1>설정</h1>
          <p>Agent가 기억하는 내용을 확인하고 지울 수 있어요</p>
        </div>
        <div className="page-title-actions">{saveBtn}</div>
      </div>
      {tabs}
      {banner}
      {saveError && <p className="field-error llm-save-error">{saveError}</p>}
      {memoryCard}
      {listCard}
      {dialogs}
    </div>
  );
}
