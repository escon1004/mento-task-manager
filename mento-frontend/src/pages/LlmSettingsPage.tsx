import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import type { LlmProvider, LlmSettings, LlmSettingsInput, LlmTestInput } from '../api/types';
import { Button, Card, Icon, Overlay, useClickOutside } from '../components/ui';
import { mmdd } from '../lib/format';
import { useApp } from '../store/AppContext';
import { useLlm } from '../store/LlmContext';

/* ---------- presets ---------- */
const PROVIDERS: { value: LlmProvider; label: string; baseUrl?: string }[] = [
  { value: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { value: 'azure', label: 'Azure OpenAI', baseUrl: 'https://YOUR-RESOURCE.openai.azure.com/openai/v1' },
  { value: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { value: 'ollama', label: 'Ollama', baseUrl: 'http://localhost:11434/v1' },
  { value: 'vllm', label: 'vLLM', baseUrl: 'http://localhost:8000/v1' },
  { value: 'lmstudio', label: 'LM Studio', baseUrl: 'http://localhost:1234/v1' },
  { value: 'custom', label: 'OpenAI 호환 · 직접 입력' },
];

export const isHttpUrl = (u: string) => /^https?:\/\/[^\s/]+/i.test(u.trim());
export const isLocal = (u: string) => /localhost|127\.0\.0\.1/.test(u);

/* ---------- form state ---------- */
export interface KeyField {
  /** true: show an input (no saved key, or the user clicked 변경) */
  editing: boolean;
  value: string;
}
interface Form {
  chat: { provider: LlmProvider; baseUrl: string; model: string; temperature: string; maxTokens: string; key: KeyField };
  embedding: { sameAsChat: boolean; baseUrl: string; model: string; dimension: number | null; key: KeyField };
}
type Status = { kind: 'idle' } | { kind: 'testing' } | { kind: 'ok'; latencyMs: number; dimension?: number | null; toolCalling?: boolean | null } | { kind: 'fail'; message: string };

const fromSettings = (s: LlmSettings): Form => ({
  chat: {
    provider: s.chat.provider,
    baseUrl: s.chat.baseUrl ?? '',
    model: s.chat.model ?? '',
    temperature: String(s.chat.temperature),
    maxTokens: String(s.chat.maxTokens),
    key: { editing: !s.chat.hasApiKey, value: '' },
  },
  embedding: {
    sameAsChat: s.embedding.sameAsChat,
    baseUrl: s.embedding.baseUrl ?? '',
    model: s.embedding.model ?? '',
    dimension: s.embedding.dimension,
    key: { editing: !s.embedding.hasApiKey, value: '' },
  },
});

/** apiKey to send: undefined = keep the stored key. */
export const keyToSend = (k: KeyField) => (k.editing && k.value.trim() ? k.value.trim() : undefined);

function validate(f: Form) {
  const e: Record<string, string> = {};
  if (!isHttpUrl(f.chat.baseUrl)) e['chat.baseUrl'] = 'http:// 또는 https:// 로 시작하는 주소를 입력하세요';
  if (!f.chat.model.trim()) e['chat.model'] = '모델 ID를 입력하세요';
  const t = Number(f.chat.temperature);
  if (f.chat.temperature === '' || Number.isNaN(t) || t < 0 || t > 2) e['chat.temperature'] = '0 ~ 2';
  const mt = Number(f.chat.maxTokens);
  if (!Number.isInteger(mt) || mt < 1 || mt > 200000) e['chat.maxTokens'] = '1 ~ 200000 정수';
  if (!f.embedding.sameAsChat && !isHttpUrl(f.embedding.baseUrl)) e['embedding.baseUrl'] = 'http:// 또는 https:// 로 시작하는 주소를 입력하세요';
  if (!f.embedding.model.trim()) e['embedding.model'] = '모델 ID를 입력하세요';
  return e;
}

/* ---------- small pieces ---------- */
function StatusChip({ status, short, kind }: { status: Status; short?: boolean; kind: 'chat' | 'embedding' }) {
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
  const detail = kind === 'embedding' && status.dimension ? `${status.dimension}차원` : `${status.latencyMs}ms`;
  return (
    <span className="llm-chip ok">
      <i /> 연결됨{short ? '' : ` · ${detail}`}
    </span>
  );
}

export function Field({ label, hint, error, children, className = '' }: { label: string; hint?: ReactNode; error?: string; children: ReactNode; className?: string }) {
  return (
    <div className={`llm-field ${error ? 'has-error' : ''} ${className}`}>
      <span className="llm-label">{label}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="llm-hint">{hint}</span> : null}
    </div>
  );
}

export function KeyInput({ field, last4, hasKey, readOnly, optional, onChange, prefix = 'sk-', ariaLabel = 'API 키' }: { prefix?: string; ariaLabel?: string; field: KeyField; last4: string | null; hasKey: boolean; readOnly: boolean; optional?: boolean; onChange: (k: KeyField) => void }) {
  if (readOnly) {
    return (
      <div className="llm-input masked disabled">
        <span>{hasKey ? '••••••••••••' : '키 없음'}</span>
        <span className="llm-inline-note">관리자만 볼 수 있어요</span>
      </div>
    );
  }
  if (!field.editing) {
    return (
      <div className="llm-input masked">
        <span className="mono">{prefix}…••••{last4 ?? ''}</span>
        <button type="button" className="llm-inline-btn link" onClick={() => onChange({ editing: true, value: '' })}>
          변경
        </button>
      </div>
    );
  }
  return (
    <div className="llm-input with-btn">
      <input
        type="password"
        autoComplete="new-password"
        value={field.value}
        onChange={(e) => onChange({ ...field, value: e.target.value })}
        placeholder={hasKey ? '새 API 키 (비워 두면 기존 키 유지)' : optional ? '키 없음 (선택 입력)' : 'sk-...'}
        aria-label={ariaLabel}
      />
      {hasKey && (
        <button type="button" className="llm-inline-btn link" onClick={() => onChange({ editing: false, value: '' })}>
          취소
        </button>
      )}
    </div>
  );
}

function ModelInput({ value, onChange, disabled, onLoad, mobile, ariaLabel, placeholder = '예: gpt-4o-mini' }: { placeholder?: string; value: string; onChange: (v: string) => void; disabled: boolean; onLoad?: () => Promise<string[]>; mobile?: boolean; ariaLabel: string }) {
  const [models, setModels] = useState<string[] | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const ref = useClickOutside<HTMLDivElement>(open, () => setOpen(false));
  const load = async () => {
    if (!onLoad) return;
    setLoading(true);
    setErr('');
    try {
      const list = await onLoad();
      setModels(list);
      setOpen(true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  const shown = models?.filter((m) => !value || m.toLowerCase().includes(value.toLowerCase()) || models.includes(value)) ?? [];
  return (
    <div className="llm-model" ref={ref}>
      <div className="llm-input with-btn">
        <input value={value} onChange={(e) => onChange(e.target.value)} onFocus={() => models && setOpen(true)} disabled={disabled} aria-label={ariaLabel} placeholder={placeholder} />
        {onLoad && (
          <button type="button" className="llm-inline-btn soft" onClick={load} disabled={disabled || loading}>
            {loading ? '불러오는 중…' : mobile ? '목록' : '목록 불러오기'}
          </button>
        )}
      </div>
      {err && <span className="field-error">{err}</span>}
      {open && shown.length > 0 && (
        <ul className="select-menu left llm-model-menu" role="listbox">
          {shown.map((m) => (
            <li key={m}>
              <button
                type="button"
                role="option"
                aria-selected={m === value}
                className={m === value ? 'selected' : ''}
                onClick={() => {
                  onChange(m);
                  setOpen(false);
                }}
              >
                {m}
                {m === value && <Icon name="check" size={14} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <label className={`llm-toggle ${disabled ? 'disabled' : ''}`}>
      <button type="button" role="switch" aria-checked={on} className={`toggle ${on ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(!on)}>
        <span className="knob" />
      </button>
      {label}
    </label>
  );
}

/* ---------- page ---------- */
export function LlmSettingsPanel({ mobile, tabs }: { mobile?: boolean; tabs?: ReactNode }) {
  const navigate = useNavigate();
  const { me } = useApp();
  const { settings, isAdmin, replace } = useLlm();
  const [form, setForm] = useState<Form | null>(null);
  const [chatStatus, setChatStatus] = useState<Status>({ kind: 'idle' });
  const [embStatus, setEmbStatus] = useState<Status>({ kind: 'idle' });
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitted, setSubmitted] = useState(false);
  const [confirm, setConfirm] = useState<{ from: string; to: string; dimFrom: number | null; dimTo: number | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');
  const [saveError, setSaveError] = useState('');
  const readOnly = !isAdmin;

  useEffect(() => {
    if (settings && !form) setForm(fromSettings(settings));
  }, [settings, form]);

  const errors = useMemo(() => (form ? validate(form) : {}), [form]);
  const dirty = useMemo(() => {
    if (!form || !settings) return false;
    const s = fromSettings(settings);
    const c = form.chat;
    const e = form.embedding;
    return (
      c.provider !== s.chat.provider ||
      c.baseUrl.trim() !== s.chat.baseUrl ||
      c.model.trim() !== s.chat.model ||
      Number(c.temperature) !== Number(s.chat.temperature) ||
      Number(c.maxTokens) !== Number(s.chat.maxTokens) ||
      !!keyToSend(c.key) ||
      e.sameAsChat !== s.embedding.sameAsChat ||
      (!e.sameAsChat && e.baseUrl.trim() !== s.embedding.baseUrl) ||
      e.model.trim() !== s.embedding.model ||
      e.dimension !== s.embedding.dimension ||
      (!e.sameAsChat && !!keyToSend(e.key))
    );
  }, [form, settings]);

  if (!form || !settings) return null;

  const showErr = (k: string) => (submitted || touched[k] ? errors[k] : undefined);
  const touch = (k: string) => () => setTouched((t) => ({ ...t, [k]: true }));
  const setChat = (patch: Partial<Form['chat']>) => {
    setForm((f) => f && { ...f, chat: { ...f.chat, ...patch } });
    if ('baseUrl' in patch || 'model' in patch || 'key' in patch) setChatStatus({ kind: 'idle' });
    if (form.embedding.sameAsChat && ('baseUrl' in patch || 'key' in patch)) setEmbStatus({ kind: 'idle' });
  };
  const setEmb = (patch: Partial<Form['embedding']>) => {
    setForm((f) => f && { ...f, embedding: { ...f.embedding, ...patch } });
    if ('baseUrl' in patch || 'model' in patch || 'key' in patch || 'sameAsChat' in patch) setEmbStatus({ kind: 'idle' });
  };

  const chatProbe = (): Omit<LlmTestInput, 'model'> => ({ target: 'chat', baseUrl: form.chat.baseUrl, apiKey: keyToSend(form.chat.key) });
  const embProbe = (): Omit<LlmTestInput, 'model'> =>
    form.embedding.sameAsChat
      ? { target: 'embedding', sameAsChat: true, baseUrl: form.chat.baseUrl, apiKey: keyToSend(form.chat.key) }
      : { target: 'embedding', baseUrl: form.embedding.baseUrl, apiKey: keyToSend(form.embedding.key) };

  const testChat = async () => {
    setChatStatus({ kind: 'testing' });
    const r = await api.testLlm({ ...chatProbe(), model: form.chat.model });
    setChatStatus(r.ok ? { kind: 'ok', latencyMs: r.latencyMs ?? 0, toolCalling: r.toolCalling } : { kind: 'fail', message: r.error?.message ?? '연결 실패' });
  };
  const testEmb = async () => {
    setEmbStatus({ kind: 'testing' });
    const r = await api.testLlm({ ...embProbe(), model: form.embedding.model });
    if (r.ok) {
      setEmbStatus({ kind: 'ok', latencyMs: r.latencyMs ?? 0, dimension: r.dimension });
      setForm((f) => f && { ...f, embedding: { ...f.embedding, dimension: r.dimension } });
    } else setEmbStatus({ kind: 'fail', message: r.error?.message ?? '연결 실패' });
  };

  const doSave = async () => {
    setSaving(true);
    setSaveError('');
    const input: LlmSettingsInput = {
      chat: {
        provider: form.chat.provider,
        baseUrl: form.chat.baseUrl,
        apiKey: keyToSend(form.chat.key),
        model: form.chat.model,
        temperature: Number(form.chat.temperature),
        maxTokens: Number(form.chat.maxTokens),
      },
      embedding: {
        sameAsChat: form.embedding.sameAsChat,
        baseUrl: form.embedding.sameAsChat ? null : form.embedding.baseUrl,
        apiKey: form.embedding.sameAsChat ? undefined : keyToSend(form.embedding.key),
        model: form.embedding.model,
        dimension: form.embedding.dimension,
      },
      baseUpdatedAt: settings.updatedAt,
    };
    try {
      const res = await api.saveLlmSettings(input, { id: me!.id, name: me!.name });
      replace(res.settings);
      // drop any raw key from front-end state right away
      setForm(fromSettings(res.settings));
      setSubmitted(false);
      setTouched({});
      setToast(res.reindex.required ? `저장했어요 · 재색인을 시작했어요 (${res.reindex.jobId})` : '저장했어요');
      window.setTimeout(() => setToast(''), 2600);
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
    const modelChanged = form.embedding.model.trim() !== settings.embedding.model;
    const dimChanged = form.embedding.dimension !== settings.embedding.dimension;
    if (modelChanged || dimChanged) {
      setConfirm({ from: settings.embedding.model ?? '–', to: form.embedding.model.trim(), dimFrom: settings.embedding.dimension, dimTo: form.embedding.dimension });
      return;
    }
    doSave();
  };

  const subtitle = `워크스페이스 공통 · 관리자만 변경할 수 있어요${settings.updatedAt ? ` · 마지막 저장 ${mmdd(settings.updatedAt.slice(0, 10))} ${settings.updatedBy?.name ?? ''}` : ''}`;
  const saveBtn = (
    <span className="save-wrap">
      <Button onClick={save} disabled={readOnly || !dirty || saving} className={mobile ? 'llm-save-mobile' : ''}>
        {saving ? '저장 중...' : '변경사항 저장'}
      </Button>
      {dirty && !readOnly && <span className="dirty-dot" aria-label="저장 안 된 변경이 있어요" />}
    </span>
  );
  const showEmbKey = !form.embedding.sameAsChat && (!mobile || !isLocal(form.embedding.baseUrl) || settings.embedding.hasApiKey);

  const chatCard = (
    <Card className="llm-card">
      <header className="llm-card-head">
        <div>
          <h2>채팅 모델 · Agent</h2>
          {!mobile && <p>Agent 채팅, 지연 알림, 일정 조정 제안에 쓰는 모델 (OpenAI 호환 /chat/completions)</p>}
        </div>
        <div className="llm-card-actions">
          <StatusChip status={chatStatus} short={mobile} kind="chat" />
          {!mobile && (
            <Button variant="secondary" onClick={testChat} disabled={readOnly || chatStatus.kind === 'testing'}>
              연결 테스트
            </Button>
          )}
        </div>
      </header>
      {chatStatus.kind === 'fail' && mobile && <p className="field-error">{chatStatus.message}</p>}
      <div className={`llm-grid ${mobile ? 'one' : 'two'}`}>
        <Field label="공급자">
          <div className="llm-select">
            <select
              value={form.chat.provider}
              disabled={readOnly}
              onChange={(e) => {
                const p = PROVIDERS.find((x) => x.value === e.target.value)!;
                setChat({ provider: p.value, ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}) });
              }}
              aria-label="공급자"
            >
              {PROVIDERS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
            <Icon name="chevronDown" size={16} />
          </div>
        </Field>
        {!mobile && (
          <Field label="모델 ID" error={showErr('chat.model')}>
            <ModelInput value={form.chat.model} onChange={(v) => setChat({ model: v })} disabled={readOnly} ariaLabel="채팅 모델 ID" onLoad={() => api.listLlmModels(chatProbe())} />
          </Field>
        )}
        <Field
          label="Base URL"
          className="span-2"
          error={showErr('chat.baseUrl')}
          hint={mobile ? undefined : '끝에 /chat/completions, /models 를 붙여 호출해요. Ollama · vLLM · LM Studio · OpenRouter 주소도 됩니다'}
        >
          <div className="llm-input">
            <input value={form.chat.baseUrl} onChange={(e) => setChat({ baseUrl: e.target.value })} onBlur={touch('chat.baseUrl')} disabled={readOnly} aria-label="채팅 Base URL" placeholder="https://api.openai.com/v1" />
          </div>
        </Field>
        <div className={`llm-key-row span-2 ${mobile ? 'one' : ''}`}>
          <Field label="API 키" hint={mobile ? undefined : 'API 키는 서버에 암호화해 저장하고, 저장한 뒤에는 끝 4자리만 보여 줘요'}>
            <KeyInput field={form.chat.key} last4={settings.chat.apiKeyLast4} hasKey={settings.chat.hasApiKey} readOnly={readOnly} optional={isLocal(form.chat.baseUrl)} onChange={(k) => setChat({ key: k })} />
          </Field>
          {!mobile && (
            <>
              <Field label="Temperature" error={showErr('chat.temperature')}>
                <div className="llm-input">
                  <input type="number" step="0.1" min={0} max={2} value={form.chat.temperature} onChange={(e) => setChat({ temperature: e.target.value })} onBlur={touch('chat.temperature')} disabled={readOnly} aria-label="Temperature" />
                </div>
              </Field>
              <Field label="최대 토큰" error={showErr('chat.maxTokens')}>
                <div className="llm-input">
                  <input type="number" step="1" min={1} value={form.chat.maxTokens} onChange={(e) => setChat({ maxTokens: e.target.value })} onBlur={touch('chat.maxTokens')} disabled={readOnly} aria-label="최대 토큰" />
                </div>
              </Field>
            </>
          )}
        </div>
        {mobile && (
          <Field label="모델 ID" error={showErr('chat.model')}>
            <ModelInput mobile value={form.chat.model} onChange={(v) => setChat({ model: v })} disabled={readOnly} ariaLabel="채팅 모델 ID" onLoad={() => api.listLlmModels(chatProbe())} />
          </Field>
        )}
      </div>
      {mobile && (
        <button type="button" className="llm-test-mobile" onClick={testChat} disabled={readOnly || chatStatus.kind === 'testing'}>
          {chatStatus.kind === 'testing' ? '테스트 중…' : chatStatus.kind === 'ok' ? `연결 테스트 · ${chatStatus.latencyMs}ms` : '연결 테스트'}
        </button>
      )}
    </Card>
  );

  const embCard = (
    <Card className="llm-card">
      <header className="llm-card-head">
        <div>
          <h2>임베딩 모델</h2>
          {!mobile && <p>Task·댓글 검색(2단계, Qdrant)에 쓰는 모델 (OpenAI 호환 /embeddings)</p>}
        </div>
        <div className="llm-card-actions">
          <StatusChip status={embStatus} short={mobile} kind="embedding" />
          {!mobile && (
            <Button variant="secondary" onClick={testEmb} disabled={readOnly || embStatus.kind === 'testing'}>
              연결 테스트
            </Button>
          )}
        </div>
      </header>
      {embStatus.kind === 'fail' && mobile && <p className="field-error">{embStatus.message}</p>}
      <Toggle on={form.embedding.sameAsChat} onChange={(v) => setEmb({ sameAsChat: v })} disabled={readOnly} label="채팅 모델과 같은 주소·키 사용" />
      <div className={`llm-grid ${mobile ? 'one' : 'two'}`}>
        {!form.embedding.sameAsChat && (
          <Field label="Base URL" error={showErr('embedding.baseUrl')} className={showEmbKey ? '' : 'span-2'}>
            <div className="llm-input">
              <input value={form.embedding.baseUrl} onChange={(e) => setEmb({ baseUrl: e.target.value })} onBlur={touch('embedding.baseUrl')} disabled={readOnly} aria-label="임베딩 Base URL" placeholder="http://localhost:11434/v1" />
            </div>
          </Field>
        )}
        {showEmbKey && (
          <Field label="API 키">
            <KeyInput field={form.embedding.key} last4={settings.embedding.apiKeyLast4} hasKey={settings.embedding.hasApiKey} readOnly={readOnly} optional onChange={(k) => setEmb({ key: k })} />
          </Field>
        )}
        <div className={`llm-emb-row span-2 ${mobile ? 'mobile' : ''}`}>
          <Field label="모델 ID" error={showErr('embedding.model')}>
            <ModelInput value={form.embedding.model} onChange={(v) => setEmb({ model: v })} disabled={readOnly} ariaLabel="임베딩 모델 ID" placeholder="예: bge-m3" mobile={mobile} onLoad={mobile ? undefined : () => api.listLlmModels(embProbe())} />
          </Field>
          <Field label="벡터 차원">
            <div className="llm-input readonly">
              <span>{form.embedding.dimension ?? '–'}</span>
              <span className="llm-tag">{mobile ? '자동' : '자동 감지'}</span>
            </div>
          </Field>
        </div>
      </div>
      <div className="llm-warning">
        <Icon name="shield" size={14} />
        {mobile ? '모델·차원을 바꾸면 벡터를 다시 만들어요 (재색인)' : '임베딩 모델이나 차원을 바꾸면 저장된 벡터를 모두 다시 만들어야 해요 (저장 시 재색인 확인)'}
      </div>
      {mobile && (
        <button type="button" className="llm-test-mobile" onClick={testEmb} disabled={readOnly || embStatus.kind === 'testing'}>
          {embStatus.kind === 'testing' ? '테스트 중…' : embStatus.kind === 'ok' ? `연결 테스트 · ${embStatus.dimension}차원` : '연결 테스트'}
        </button>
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
          <div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="reindex-title">
            <h2 id="reindex-title">재색인이 필요합니다. 계속할까요?</h2>
            <p>
              임베딩 {confirm.from !== confirm.to ? `모델이 ${confirm.from} → ${confirm.to}` : `차원이 ${confirm.dimFrom ?? '–'} → ${confirm.dimTo ?? '–'}`}(으)로 바뀌어 저장된 벡터를 모두 다시 만들어요. 재색인이 끝날 때까지 검색 결과가 정확하지 않을 수 있어요.
            </p>
            {confirm.from !== confirm.to && confirm.dimFrom === confirm.dimTo && <p className="muted small">연결 테스트로 새 모델의 차원을 먼저 확인하는 것을 권장해요.</p>}
            <div className="confirm-actions">
              <Button variant="secondary" onClick={() => setConfirm(null)}>
                취소
              </Button>
              <Button onClick={doSave} disabled={saving}>
                {saving ? '저장 중...' : '저장하고 재색인'}
              </Button>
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
          <h1>LLM</h1>
          <span />
        </header>
        <div className="m-llm-body">
          {banner}
          {saveError && <p className="field-error">{saveError}</p>}
          {chatCard}
          {embCard}
        </div>
        <footer className="m-llm-foot">{saveBtn}</footer>
        {dialogs}
      </div>
    );
  }

  return (
    <div className="llm-page">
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
      {chatCard}
      {embCard}
      {dialogs}
    </div>
  );
}
