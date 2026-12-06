import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import type { SearchMode, SearchSettings, SearchSettingsInput, SearchTokenizer, TaskSearchResult } from '../api/types';
import { MatchLine, ModeChip, sourceLabel } from '../components/search/SearchParts';
import { Button, Card, Icon, Overlay, ProgressBar, Segmented } from '../components/ui';
import { mmdd } from '../lib/format';
import { useApp } from '../store/AppContext';
import { useLlm } from '../store/LlmContext';
import { Field, isHttpUrl, KeyInput, keyToSend, type KeyField } from './LlmSettingsPage';

const MODES: { value: SearchMode; label: string }[] = [
  { value: 'hybrid', label: '하이브리드' },
  { value: 'semantic', label: '의미' },
  { value: 'keyword', label: '키워드' },
];
const TOKENIZERS: { value: SearchTokenizer; label: string }[] = [
  { value: 'ko_bigram', label: '한글 2글자 단위 토큰' },
  { value: 'whitespace', label: '공백 단위' },
];

interface Form {
  url: string;
  collection: string;
  key: KeyField;
  defaultMode: SearchMode;
  sources: { task: boolean; checklist: boolean; comment: boolean };
  tokenizer: SearchTokenizer;
  candidates: string;
}
type Conn = { kind: 'idle' } | { kind: 'testing' } | { kind: 'ok'; version: string; latencyMs: number } | { kind: 'fail'; message: string };
type Confirm = { kind: 'save'; reasons: string[] } | { kind: 'full' };

const fromSettings = (s: SearchSettings): Form => ({
  url: s.qdrant.url,
  collection: s.qdrant.collection,
  key: { editing: !s.qdrant.hasApiKey, value: '' },
  defaultMode: s.search.defaultMode,
  sources: { ...s.search.sources },
  tokenizer: s.search.tokenizer,
  candidates: String(s.search.candidates),
});

function validate(f: Form) {
  const e: Record<string, string> = {};
  if (!isHttpUrl(f.url)) e.url = 'http:// 또는 https:// 로 시작하는 주소를 입력하세요';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(f.collection.trim())) e.collection = '영문·숫자·_·- 만 쓸 수 있어요';
  const n = Number(f.candidates);
  if (!Number.isInteger(n) || n < 10 || n > 200) e.candidates = '10 ~ 200';
  if (!f.sources.task && !f.sources.checklist && !f.sources.comment) e.sources = '하나 이상 선택하세요';
  return e;
}

const pad = (n: number) => String(n).padStart(2, '0');
const fmtTime = (iso: string | null) => {
  if (!iso) return '–';
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function ConnChip({ status, short }: { status: Conn; short?: boolean }) {
  if (status.kind === 'idle') return <span className="llm-chip idle">미확인</span>;
  if (status.kind === 'testing')
    return (
      <span className="llm-chip testing">
        <span className="spinner" /> 테스트 중
      </span>
    );
  if (status.kind === 'fail')
    return (
      <span className="llm-chip fail" title={status.message}>
        <i /> 실패{short ? '' : ` · ${status.message}`}
      </span>
    );
  return (
    <span className="llm-chip ok">
      <i /> 연결됨{short ? '' : ` · ${status.version} · ${status.latencyMs}ms`}
    </span>
  );
}

function Check({ checked, onChange, disabled, children }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; children: ReactNode }) {
  return (
    <label className={`srch-check ${disabled ? 'disabled' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  );
}

export function SearchSettingsPanel({ mobile, tabs }: { mobile?: boolean; tabs?: ReactNode }) {
  const navigate = useNavigate();
  const { me, project } = useApp();
  const { isAdmin, settings: llm } = useLlm();
  const readOnly = !isAdmin;
  const [settings, setSettings] = useState<SearchSettings | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [conn, setConn] = useState<Conn>({ kind: 'idle' });
  const [submitted, setSubmitted] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [toast, setToast] = useState('');
  const [job, setJob] = useState<{ id: string; processed: number; total: number } | null>(null);
  const toastTimer = useRef<number>();

  const showToast = (t: string) => {
    setToast(t);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2600);
  };

  const load = useCallback(async () => {
    const s = await api.getSearchSettings(isAdmin);
    setSettings(s);
    if (s.index.job) setJob(s.index.job);
    return s;
  }, [isAdmin]);

  useEffect(() => {
    load().then((s) => setForm(fromSettings(s)));
  }, [load]);

  // poll the reindex job until it finishes, then refresh the index card
  useEffect(() => {
    if (!job) return;
    let alive = true;
    const id = window.setInterval(async () => {
      const st = await api.getReindexJob(job.id).catch(() => null);
      if (!alive || !st) return;
      if (st.status === 'done' || st.status === 'failed') {
        window.clearInterval(id);
        setJob(null);
        const s = await load();
        if (alive) {
          setSettings(s);
          showToast(st.status === 'done' ? `재색인을 마쳤어요 · 벡터 ${s.index.counts.total}개` : '재색인에 실패했어요');
        }
      } else setJob((j) => (j && j.id === job.id ? { ...j, processed: st.processed, total: st.total } : j));
    }, 500);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
    // re-arm only when a new job starts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id]);

  const errors = useMemo(() => (form ? validate(form) : {}), [form]);
  const dirty = useMemo(() => {
    if (!form || !settings) return false;
    const s = fromSettings(settings);
    return (
      form.url.trim() !== s.url ||
      form.collection.trim() !== s.collection ||
      !!keyToSend(form.key) ||
      form.defaultMode !== s.defaultMode ||
      form.tokenizer !== s.tokenizer ||
      Number(form.candidates) !== Number(s.candidates) ||
      form.sources.task !== s.sources.task ||
      form.sources.checklist !== s.sources.checklist ||
      form.sources.comment !== s.sources.comment
    );
  }, [form, settings]);

  if (!form || !settings) return null;

  const set = (patch: Partial<Form>) => {
    setForm((f) => f && { ...f, ...patch });
    if ('url' in patch || 'key' in patch) setConn({ kind: 'idle' });
  };
  const err = (k: string) => (submitted ? errors[k] : undefined);

  const test = async () => {
    setConn({ kind: 'testing' });
    const r = await api.testSearch({ url: form.url, apiKey: keyToSend(form.key), collection: form.collection });
    setConn(r.ok ? { kind: 'ok', version: r.version ?? '', latencyMs: r.latencyMs ?? 0 } : { kind: 'fail', message: r.error?.message ?? '연결 실패' });
  };

  const doSave = async () => {
    setSaving(true);
    setSaveError('');
    const input: SearchSettingsInput = {
      qdrant: { url: form.url, apiKey: keyToSend(form.key), collection: form.collection },
      search: { defaultMode: form.defaultMode, sources: form.sources, tokenizer: form.tokenizer, candidates: Number(form.candidates) },
      baseUpdatedAt: settings.updatedAt,
    };
    try {
      const res = await api.saveSearchSettings(input, { id: me!.id, name: me!.name });
      setSettings(res.settings);
      setForm(fromSettings(res.settings)); // no raw key stays in front-end state
      setSubmitted(false);
      if (res.reindex.required && res.settings.index.job) setJob(res.settings.index.job);
      showToast(res.reindex.required ? `저장했어요 · 재색인을 시작했어요 (${res.reindex.jobId})` : '저장했어요');
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
      setConfirm(null);
    }
  };

  const save = () => {
    setSubmitted(true);
    if (Object.keys(errors).length) return;
    const s = settings.search;
    const reasons: string[] = [];
    if (form.tokenizer !== s.tokenizer) reasons.push(`키워드 토큰화: ${TOKENIZERS.find((t) => t.value === s.tokenizer)?.label} → ${TOKENIZERS.find((t) => t.value === form.tokenizer)?.label}`);
    if (form.sources.task !== s.sources.task || form.sources.checklist !== s.sources.checklist || form.sources.comment !== s.sources.comment) reasons.push('색인 대상이 바뀌었어요');
    if (form.collection.trim() !== settings.qdrant.collection) reasons.push(`컬렉션: ${settings.qdrant.collection} → ${form.collection.trim()}`);
    if (reasons.length) setConfirm({ kind: 'save', reasons });
    else doSave();
  };

  const runFull = async () => {
    const { jobId } = await api.startSearchReindex();
    setConfirm(null);
    const s = await load();
    setJob(s.index.job ?? { id: jobId, processed: 0, total: s.index.counts.total });
  };

  const idx = settings.index;
  const pct = job && job.total ? Math.round((job.processed / job.total) * 100) : 0;
  const pill = job ? (
    <span className="srch-pill indexing">색인 중 {pct}%</span>
  ) : idx.status === 'error' ? (
    <span className="srch-pill error">오류</span>
  ) : (
    <span className="srch-pill ready">최신 · 대기 {idx.pending}</span>
  );
  const embLabel = llm?.embedding.model ? `${llm.embedding.model} · ${llm.embedding.dimension ?? '–'}차원` : '임베딩 모델이 없어요';

  const subtitle = `워크스페이스 공통 · 관리자만 변경할 수 있어요${settings.updatedAt ? ` · 마지막 저장 ${mmdd(settings.updatedAt.slice(0, 10))} ${settings.updatedBy?.name ?? ''}` : ''}`;
  const saveBtn = (
    <span className="save-wrap">
      <Button onClick={save} disabled={readOnly || !dirty || saving} className={mobile ? 'llm-save-mobile' : ''}>
        {saving ? '저장 중...' : '변경사항 저장'}
      </Button>
      {dirty && !readOnly && <span className="dirty-dot" aria-label="저장 안 된 변경이 있어요" />}
    </span>
  );

  /* ---- cards ---- */
  const connCard = (
    <Card className="llm-card">
      <header className="llm-card-head">
        <div>
          <h2>Qdrant 연결</h2>
          {!mobile && <p>백엔드가 이 주소로 Qdrant에 접속해 Task·댓글 벡터를 저장하고 검색해요</p>}
        </div>
        <div className="llm-card-actions">
          <ConnChip status={conn} short={mobile} />
          {!mobile && (
            <Button variant="secondary" onClick={test} disabled={readOnly || conn.kind === 'testing'}>
              연결 테스트
            </Button>
          )}
        </div>
      </header>
      {conn.kind === 'fail' && mobile && <p className="field-error">{conn.message}</p>}
      <div className={mobile ? 'llm-grid one' : 'srch-conn-row'}>
        <Field label="URL" error={err('url')}>
          <div className="llm-input">
            <input value={form.url} onChange={(e) => set({ url: e.target.value })} disabled={readOnly} aria-label="Qdrant URL" placeholder="http://localhost:6333" />
          </div>
        </Field>
        <Field label="API 키">
          <KeyInput prefix="" ariaLabel="Qdrant API 키" field={form.key} last4={settings.qdrant.apiKeyLast4} hasKey={settings.qdrant.hasApiKey} readOnly={readOnly} optional onChange={(k) => set({ key: k })} />
        </Field>
        {!mobile && (
          <Field label="컬렉션 이름" error={err('collection')}>
            <div className="llm-input">
              <input value={form.collection} onChange={(e) => set({ collection: e.target.value })} disabled={readOnly} aria-label="컬렉션 이름" placeholder="mento_tasks" />
            </div>
          </Field>
        )}
      </div>
      {mobile && (
        <button type="button" className="llm-test-mobile" onClick={test} disabled={readOnly || conn.kind === 'testing'}>
          {conn.kind === 'testing' ? '테스트 중…' : conn.kind === 'ok' ? `연결 테스트 · ${conn.version} · ${conn.latencyMs}ms` : '연결 테스트'}
        </button>
      )}
    </Card>
  );

  const sourcesField = (
    <Field label="색인 대상" error={err('sources')}>
      <div className="srch-checks">
        <Check checked={form.sources.task} disabled={readOnly} onChange={(v) => set({ sources: { ...form.sources, task: v } })}>
          {mobile ? 'Task' : 'Task 제목·설명'}
        </Check>
        <Check checked={form.sources.checklist} disabled={readOnly} onChange={(v) => set({ sources: { ...form.sources, checklist: v } })}>
          체크리스트
        </Check>
        <Check checked={form.sources.comment} disabled={readOnly} onChange={(v) => set({ sources: { ...form.sources, comment: v } })}>
          댓글
        </Check>
      </div>
    </Field>
  );
  const tokenizerSelect = (
    <div className="llm-select">
      <select value={form.tokenizer} disabled={readOnly} onChange={(e) => set({ tokenizer: e.target.value as SearchTokenizer })} aria-label="키워드 검색 토큰화">
        {TOKENIZERS.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </select>
      <Icon name="chevronDown" size={16} />
    </div>
  );

  const hybridCard = (
    <Card className="llm-card">
      <header className="llm-card-head">
        <div>
          <h2>하이브리드 검색</h2>
          {!mobile && <p>헤더 검색창 · 칸반 검색 · Agent가 같은 방식으로 Task를 찾아요. 의미 검색과 키워드 검색 결과를 RRF로 합쳐요</p>}
        </div>
      </header>
      {mobile ? (
        <div className="llm-grid one">
          <Field label="기본 검색 방식">
            <Segmented className="srch-modes" value={form.defaultMode} options={MODES} onChange={(v) => set({ defaultMode: v })} disabled={readOnly} ariaLabel="기본 검색 방식" />
          </Field>
          {sourcesField}
          <Field label="키워드 검색 (BM25)">{tokenizerSelect}</Field>
        </div>
      ) : (
        <div className="llm-grid two">
          <Field label="기본 검색 방식">
            <Segmented className="srch-modes" value={form.defaultMode} options={MODES} onChange={(v) => set({ defaultMode: v })} disabled={readOnly} ariaLabel="기본 검색 방식" />
          </Field>
          <Field label="임베딩 모델">
            <div className="llm-input readonly">
              <span>{embLabel}</span>
              <Link to="/settings/llm" className="llm-inline-btn link srch-llm-link">
                LLM 설정에서 변경
              </Link>
            </div>
          </Field>
          {sourcesField}
          <div className="srch-bm25-row">
            <Field label="키워드 검색 (BM25)">{tokenizerSelect}</Field>
            <Field label="후보 수" error={err('candidates')}>
              <div className="llm-input">
                <input type="number" min={10} max={200} step={10} value={form.candidates} onChange={(e) => set({ candidates: e.target.value })} disabled={readOnly} aria-label="후보 수" />
                <span className="llm-inline-note">건씩</span>
              </div>
            </Field>
          </div>
        </div>
      )}
    </Card>
  );

  const stats = (
    <div className="srch-stats">
      <div>
        <strong>{idx.counts.task}</strong>
        <span>Task</span>
      </div>
      <div>
        <strong>{idx.counts.comment}</strong>
        <span>댓글</span>
      </div>
      <div>
        <strong>{idx.counts.total}</strong>
        <span>{mobile ? '합계' : '벡터 합계'}</span>
      </div>
    </div>
  );
  const indexCard = (
    <Card className="llm-card srch-index">
      <header className="llm-card-head">
        <h2>색인 상태</h2>
        {pill}
      </header>
      {!mobile && (
        <p className="srch-alias">
          컬렉션 {idx.collection} → 별칭 {idx.alias}
        </p>
      )}
      {idx.status === 'error' && (
        <p className="llm-warning srch-down" role="status">
          <Icon name="shield" size={14} /> {idx.error || 'Qdrant에 연결할 수 없어요'}. 그동안 검색은 키워드 모드로 동작해요.
        </p>
      )}
      {stats}
      {job && (
        <div className="srch-progress">
          <ProgressBar value={pct} height={6} />
          <span>
            {job.processed} / {job.total}
          </span>
        </div>
      )}
      {mobile ? (
        <div className="srch-index-foot">
          <span>
            마지막 색인 {fmtTime(idx.lastIndexedAt)}
            {idx.counts.sparseOnly > 0 ? ` · 키워드 전용 ${idx.counts.sparseOnly}건` : ''}
          </span>
          <button type="button" className="llm-inline-btn link" onClick={() => setConfirm({ kind: 'full' })} disabled={readOnly || !!job}>
            {job ? '재색인 중…' : '전체 재색인'}
          </button>
        </div>
      ) : (
        <>
          <p className="srch-last">
            마지막 색인 {fmtTime(idx.lastIndexedAt)} · 키워드 전용 {idx.counts.sparseOnly}건
          </p>
          {idx.counts.sparseOnly > 0 && !job && (
            <p className="llm-warning srch-fill">
              <Icon name="shield" size={14} /> 임베딩 없이 색인된 {idx.counts.sparseOnly}건은 키워드로만 찾을 수 있어요.
              <button type="button" className="llm-inline-btn link" onClick={() => setConfirm({ kind: 'full' })} disabled={readOnly}>
                임베딩 채우기
              </button>
            </p>
          )}
          <Button variant="secondary" className="srch-full-btn" onClick={() => setConfirm({ kind: 'full' })} disabled={readOnly || !!job}>
            {job ? '재색인 중…' : '전체 재색인'}
          </Button>
          <p className="llm-hint srch-note">
            재색인은 새 컬렉션을 다 만든 뒤 별칭을 옮겨요.
            <br />
            그동안에도 검색은 계속 돼요.
          </p>
        </>
      )}
    </Card>
  );

  const banner = readOnly && (
    <div className="llm-readonly">
      <Icon name="shield" size={14} /> 관리자만 변경할 수 있어요. 지금은 읽기 전용으로 보여요.
    </div>
  );

  const dialogs = (
    <>
      {confirm && (
        <Overlay onClose={() => setConfirm(null)}>
          <div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="srch-reindex-title">
            <h2 id="srch-reindex-title">{confirm.kind === 'full' ? '전체 재색인을 시작할까요?' : '재색인이 필요합니다. 계속할까요?'}</h2>
            {confirm.kind === 'save' && (
              <ul className="srch-reasons">
                {confirm.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}
            <p>
              새 컬렉션에 Task {idx.counts.task}개{form.sources.comment ? `, 댓글 ${idx.counts.comment}개` : ''}를 다시 색인한 뒤 별칭을 옮겨요. 그동안에도 검색은 지금 색인으로 계속 돼요.
            </p>
            <div className="confirm-actions">
              <Button variant="secondary" onClick={() => setConfirm(null)}>
                취소
              </Button>
              {confirm.kind === 'full' ? (
                <Button onClick={runFull}>재색인 시작</Button>
              ) : (
                <Button onClick={doSave} disabled={saving}>
                  {saving ? '저장 중...' : '저장하고 재색인'}
                </Button>
              )}
            </div>
          </div>
        </Overlay>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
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
          <h1>검색</h1>
          <span />
        </header>
        <div className="m-llm-body">
          {banner}
          {saveError && <p className="field-error">{saveError}</p>}
          {connCard}
          {hybridCard}
          {indexCard}
        </div>
        <footer className="m-llm-foot">{saveBtn}</footer>
        {dialogs}
      </div>
    );
  }

  return (
    <div className="llm-page srch-page">
      <div className="page-title">
        <div>
          <h1>설정</h1>
          <p>{subtitle}</p>
        </div>
        <div className="page-title-actions">{saveBtn}</div>
      </div>
      {tabs}
      {banner}
      {saveError && <p className="field-error llm-save-error">{saveError}</p>}
      {connCard}
      {hybridCard}
      <div className="srch-bottom">
        {indexCard}
        <SearchTestCard projectId={project?.id} projectName={project?.name} mode={form.defaultMode} />
      </div>
      {dialogs}
    </div>
  );
}

/** Desktop only: runs the project search with the mode picked above (unsaved choices included). */
function SearchTestCard({ projectId, projectName, mode }: { projectId?: string; projectName?: string; mode: SearchMode }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<TaskSearchResult | null>(null);
  const run = async () => {
    if (!projectId || !q.trim()) return;
    setBusy(true);
    try {
      setRes(await api.searchTasks(projectId, { q, mode, limit: 10 }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="llm-card srch-test">
      <header className="llm-card-head">
        <h2>검색 테스트</h2>
        <span className="muted small">{projectName}</span>
      </header>
      <form
        className="srch-test-form"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <div className="llm-input">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="예: 결제 오류" aria-label="검색 테스트 검색어" />
        </div>
        <Button type="submit" disabled={busy || !q.trim()}>
          {busy ? '검색 중' : '검색'}
        </Button>
      </form>
      {res && (
        <>
          <div className="srch-test-meta">
            <ModeChip mode={res.mode} tookMs={res.tookMs} />
            <span className="muted small">{res.items.length}건</span>
          </div>
          {res.items.length === 0 ? (
            <p className="muted small srch-empty">결과가 없어요</p>
          ) : (
            <ul className="srch-results">
              {res.items.map((it) => (
                <li key={it.task.id}>
                  <button type="button" onClick={() => navigate(`/kanban/task/${it.task.id}`)}>
                    <span className="srch-result-top">
                      <strong>{it.task.title}</strong>
                      <span className="srch-src">{sourceLabel(it.sources)}</span>
                    </span>
                    <MatchLine match={it.matches[0]} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
