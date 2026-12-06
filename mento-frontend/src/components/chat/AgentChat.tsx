import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { agentClient, TOOL_LABEL, type AgentClient } from '../../api/agent';
import { api } from '../../api/client';
import { ApiError } from '../../api/http';
import type { AgentAction, AgentConversation, AgentMemory, AgentMessage } from '../../api/types';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { useApp } from '../../store/AppContext';
import { useLlm } from '../../store/LlmContext';
import { Avatar, Icon, useClickOutside } from '../ui';
import { KIND_LABEL } from './memoryLabels';
import { Markdown } from './Markdown';
import './chat.css';

interface AgentState {
  conversations: AgentConversation[];
  activeId: string | null;
  messages: AgentMessage[];
  typing: boolean;
  /** tools the Agent ran in the turn in flight (SSE `tool` events), in order */
  toolRuns: ToolRun[];
  /** tools each reply of this session used, by reply id (collapsed "도구 2개 사용") */
  usedTools: Record<string, ToolRun[]>;
  /** reply text received so far (SSE delta) for the active conversation */
  streaming: string;
  send: (text: string) => void;
  /** run a suggested action; confirm=true applies a previewed change, cancel just closes it */
  runAction: (messageId: string, action: AgentAction, mode: 'run' | 'confirm' | 'cancel') => void;
  newConversation: () => void;
  selectConversation: (id: string) => void;
  /** open any of my conversations (switches project when needed) and bring the Agent panel up */
  openConversation: (id: string) => Promise<void>;
  /** bumps when something asks the panel to open (tablet slide-over) */
  openRequest: number;
  /** older messages exist for the active conversation (nextCursor) */
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder: () => Promise<void>;
}
const Ctx = createContext<AgentState | null>(null);

export interface ToolRun {
  name: string;
  /** running label, e.g. "Task 검색 중…" */
  label: string;
  state: 'running' | 'done' | 'error';
}
/** "Task 검색 중…" → "Task 검색" */
const toolBase = (label: string) => label.replace(/\s*(중)?\s*(…|\.\.\.)?$/, '');

/** Conversations per project and user; the transport is any AgentClient. */
export function AgentProvider({ children, client = agentClient }: { children: ReactNode; client?: AgentClient }) {
  const { project, tasks, users, me, switchProject } = useApp();
  const { settings } = useLlm();
  const bp = useBreakpoint();
  const navigate = useNavigate();
  const [conversations, setConversations] = useState<AgentConversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [byConv, setByConv] = useState<Record<string, AgentMessage[]>>({});
  const [cursors, setCursors] = useState<Record<string, string | null>>({});
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [typing, setTyping] = useState(false);
  const [toolRuns, setToolRuns] = useState<ToolRun[]>([]);
  const [usedTools, setUsedTools] = useState<Record<string, ToolRun[]>>({});
  const [stream, setStream] = useState<{ cid: string; text: string } | null>(null);
  const [openRequest, setOpenRequest] = useState(0);
  const pending = useRef<string | null>(null);
  const pid = project?.id ?? '';
  const uid = me?.id ?? '';

  const loadMessages = useCallback(
    async (cid: string) => {
      const page = await client.listMessages(cid, uid);
      setByConv((s) => ({ ...s, [cid]: page.items }));
      setCursors((c) => ({ ...c, [cid]: page.nextCursor }));
    },
    [client, uid],
  );

  // switching project (or user) shows that project's most recent conversation
  useEffect(() => {
    if (!pid || !uid) return;
    let alive = true;
    (async () => {
      let list = await client.listConversations(pid, uid);
      if (!list.length) list = [await client.createConversation(pid, uid)];
      if (!alive) return;
      setConversations(list);
      const want = pending.current && list.some((c) => c.id === pending.current) ? pending.current : list[0].id;
      pending.current = null;
      setActiveId(want);
      await loadMessages(want);
    })();
    return () => {
      alive = false;
    };
  }, [client, pid, uid, loadMessages]);

  const selectConversation = useCallback(
    (cid: string) => {
      setActiveId(cid);
      if (!byConv[cid]) loadMessages(cid);
    },
    [byConv, loadMessages],
  );

  const newConversation = useCallback(async () => {
    if (!pid || !uid) return;
    const c = await client.createConversation(pid, uid);
    setConversations((l) => [c, ...l]);
    setByConv((s) => ({ ...s, [c.id]: [] }));
    setActiveId(c.id);
  }, [client, pid, uid]);

  const openConversation = useCallback(
    async (cid: string) => {
      const c = await client.getConversation(cid, uid);
      if (c.projectId !== pid) {
        pending.current = cid;
        switchProject(c.projectId);
      } else selectConversation(cid);
      setOpenRequest((n) => n + 1);
      if (bp === 'mobile') navigate('/agent');
    },
    [client, uid, pid, switchProject, selectConversation, bp, navigate],
  );

  const loadOlder = useCallback(async () => {
    const cid = activeId;
    const cursor = cid ? cursors[cid] : null;
    if (!cid || !cursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await client.listMessages(cid, uid, cursor);
      setByConv((s) => ({ ...s, [cid]: [...page.items, ...(s[cid] ?? [])] }));
      setCursors((c) => ({ ...c, [cid]: page.nextCursor }));
    } finally {
      setLoadingOlder(false);
    }
  }, [activeId, cursors, loadingOlder, client, uid]);

  const agentCtx = () => {
    const chat = settings?.chat;
    return {
      projectId: project!.id,
      projectName: project!.name,
      model: { baseUrl: chat?.baseUrl ?? '', model: chat?.model ?? '', temperature: chat?.temperature ?? 0.2, maxTokens: chat?.maxTokens ?? 4096 },
      tasks,
      users,
    };
  };

  const runAction = useCallback(
    async (messageId: string, action: AgentAction, mode: 'run' | 'confirm' | 'cancel') => {
      const cid = activeId;
      if (!project || !cid) return;
      const setStatus = (status: string) =>
        setByConv((s) => ({
          ...s,
          [cid]: (s[cid] ?? []).map((m) => (m.id === messageId ? { ...m, actions: m.actions?.map((a) => (a.id === action.id ? { ...a, status } : a)) } : m)),
        }));
      setStatus('running');
      try {
        const r = await client.act(project.id, action.id, mode, agentCtx());
        setStatus(r.status);
        if (r.reply) setByConv((s) => ({ ...s, [cid]: [...(s[cid] ?? []), r.reply!] }));
      } catch (e) {
        setStatus(action.status ?? 'pending');
        const err = e instanceof ApiError ? e : null;
        setByConv((s) => ({ ...s, [cid]: [...(s[cid] ?? []), { id: `e${Date.now()}`, role: 'agent', time: '', content: err?.message ?? '제안을 실행하지 못했어요', errorCode: err?.code ?? 'ERROR' }] }));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, project, activeId, tasks, users, settings],
  );

  const send = useCallback(
    async (text: string) => {
      if (!project || !activeId) return;
      const cid = activeId;
      const now = new Date();
      const time = `${now.getHours() < 12 ? '오전' : '오후'} ${((now.getHours() + 11) % 12) + 1}:${String(now.getMinutes()).padStart(2, '0')}`;
      const mine: AgentMessage = { id: `u${Date.now()}`, role: 'user', content: text, time };
      setByConv((s) => ({ ...s, [cid]: [...(s[cid] ?? []), mine] }));
      setTyping(true);
      // tool events: a real MCP call takes ~50ms, then the model writes the next turn for ~1s;
      // keep each finished tool on screen (✓) until the answer starts instead of clearing on 'end'
      let runs: ToolRun[] = [];
      setToolRuns(runs);
      try {
        const { reply, title } = await client.send({ projectId: project.id, userId: uid, conversationId: cid }, text, agentCtx(), {
          onTool: (e) => {
            const label = e.label ?? TOOL_LABEL[e.name] ?? e.name;
            if (e.status === 'start') runs = [...runs, { name: e.name, label, state: 'running' }];
            else {
              const state = e.status === 'error' ? 'error' : 'done';
              let i = runs.length - 1;
              while (i >= 0 && !(runs[i].name === e.name && runs[i].state === 'running')) i--;
              runs = i < 0 ? [...runs, { name: e.name, label, state }] : runs.map((r, j) => (j === i ? { ...r, state } : r));
            }
            setToolRuns(runs);
          },
          onDelta: (t) => {
            setStream((s) => ({ cid, text: (s?.cid === cid ? s.text : '') + t }));
          },
        });
        setStream(null);
        if (runs.length) setUsedTools((u) => ({ ...u, [reply.id]: runs }));
        setByConv((s) => ({ ...s, [cid]: [...(s[cid] ?? []), reply] }));
        // most recent first: the conversation that just got a reply moves to the top
        setConversations((l) => {
          const c = l.find((x) => x.id === cid);
          return c ? [{ ...c, title, lastMessageAt: new Date().toISOString() }, ...l.filter((x) => x.id !== cid)] : l;
        });
      } catch (e) {
        const err = e instanceof ApiError ? e : null;
        const content = err?.code === 'LLM_NOT_CONFIGURED' ? '모델이 연결되지 않았어요.' : (err?.message ?? 'Agent 응답을 받지 못했어요');
        setByConv((s) => ({ ...s, [cid]: [...(s[cid] ?? []), { id: `e${Date.now()}`, role: 'agent', time: '', content, errorCode: err?.code ?? 'ERROR' }] }));
      } finally {
        setTyping(false);
        setToolRuns([]);
        setStream(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, project, activeId, tasks, users, settings, uid],
  );

  return (
    <Ctx.Provider value={{ conversations, activeId, messages: (activeId && byConv[activeId]) || [], typing, toolRuns, usedTools, streaming: stream && stream.cid === activeId ? stream.text : '', send, runAction, newConversation, selectConversation, openConversation, openRequest, hasOlder: !!(activeId && cursors[activeId]), loadingOlder, loadOlder }}>
      {children}
    </Ctx.Provider>
  );
}

export const useAgent = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAgent outside AgentProvider');
  return v;
};

const convTime = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return d.toDateString() === today.toDateString() ? `${d.getHours() < 12 ? '오전' : '오후'} ${((d.getHours() + 11) % 12) + 1}:${p(d.getMinutes())}` : `${p(d.getMonth() + 1)}.${p(d.getDate())}`;
};

/** 대화 목록 dropdown + 새 대화 button */
export function ConversationControls() {
  const { conversations, activeId, selectConversation, newConversation, typing } = useAgent();
  const [open, setOpen] = useState(false);
  const ref = useClickOutside<HTMLDivElement>(open, () => setOpen(false));
  return (
    <div className="conv-controls" ref={ref}>
      <button type="button" className="btn btn-icon" onClick={() => setOpen((o) => !o)} aria-label="대화 목록" aria-expanded={open} title="대화 목록">
        <Icon name="menu" size={17} />
      </button>
      <button type="button" className="btn btn-icon" onClick={newConversation} disabled={typing} aria-label="새 대화" title="새 대화">
        <Icon name="plus" size={18} />
      </button>
      {open && (
        <ul className="select-menu conv-menu" role="listbox" aria-label="대화 목록">
          {conversations.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                role="option"
                aria-selected={c.id === activeId}
                className={c.id === activeId ? 'selected' : ''}
                disabled={typing}
                onClick={() => {
                  selectConversation(c.id);
                  setOpen(false);
                }}
              >
                <span className="conv-title">{c.title}</span>
                <span className="conv-time">{convTime(c.lastMessageAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ChatHeader({ onClose }: { onClose?: () => void }) {
  const { settings, chatReady } = useLlm();
  return (
    <div className="chat-header">
      <Avatar user={{ name: 'Agent', color: '#6366F1' }} size="sm" />
      <span className="chat-header-name">Agent</span>
      <span className={`chat-online ${chatReady ? '' : 'off'}`} aria-label={chatReady ? '온라인' : '모델 미연결'} />
      {chatReady && (
        <span className="chat-model" title={`${settings!.chat.baseUrl}`}>
          {settings!.chat.model}
        </span>
      )}
      <span style={{ flex: 1 }} />
      <ConversationControls />
      {onClose && (
        <button type="button" className="btn btn-icon" onClick={onClose} aria-label="Agent 패널 닫기">
          <Icon name="close" size={18} />
        </button>
      )}
    </div>
  );
}

/** "기억 2개 참고" under a reply: opens a popover with the memories it used */
function MemoryRefs({ ids }: { ids: string[] }) {
  const { me } = useApp();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AgentMemory[] | null>(null);
  const ref = useClickOutside<HTMLDivElement>(open, () => setOpen(false));
  const toggle = async () => {
    setOpen((o) => !o);
    if (!items && me) setItems(await api.getMemoriesByIds(ids, me.id));
  };
  return (
    <div className="mem-refs" ref={ref}>
      <button type="button" className="mem-refs-btn" onClick={toggle} aria-expanded={open}>
        기억 {ids.length}개 참고
      </button>
      {open && (
        <div className="mem-refs-pop" role="dialog" aria-label="참고한 기억">
          {!items ? (
            <p className="muted small">불러오는 중…</p>
          ) : items.length === 0 ? (
            <p className="muted small">지워진 기억이에요</p>
          ) : (
            <ul>
              {items.map((m) => (
                <li key={m.id}>
                  <span className={`mem-kind ${m.kind}`}>{KIND_LABEL[m.kind]}</span>
                  <span>{m.text}</span>
                </li>
              ))}
            </ul>
          )}
          <Link to="/settings/memory" className="mem-refs-link" onClick={() => setOpen(false)}>
            기억 관리
          </Link>
        </div>
      )}
    </div>
  );
}

const ACTION_DONE: Record<string, string> = { done: '완료', failed: '실패', cancelled: '취소함' };
/** two "알림 보내기" chips are told apart by the agent's summary */
const actionLabel = (a: AgentAction, all: AgentAction[]) => (a.summary && all.filter((x) => x.label === a.label).length > 1 ? a.summary : a.label);

export function MessageBubble({ message, onAction, tools }: { message: AgentMessage; onAction?: (messageId: string, a: AgentAction, mode: 'run' | 'confirm' | 'cancel') => void; tools?: ToolRun[] }) {
  const { userById } = useApp();
  return (
    <div className={`msg msg-${message.role} ${message.errorCode ? 'msg-error' : ''}`}>
      {tools && tools.length > 0 && <UsedTools runs={tools} />}
      <div className="bubble">
        {message.role === 'agent' && !message.errorCode ? <Markdown text={message.content} /> : <p className="msg-plain">{message.content}</p>}
        {message.errorCode === 'LLM_NOT_CONFIGURED' && (
          <p>
            <Link to="/settings/llm">설정 &gt; LLM</Link> 에서 모델을 연결하세요
          </p>
        )}
        {message.tasks && message.tasks.length > 0 && (
          <ul className="bubble-tasks">
            {message.tasks.map((t, i) => (
              <li key={t.taskId ?? `${t.title}-${i}`}>
                <Avatar user={userById(t.assigneeId)} size={14} />
                <span className="bt-title">
                  {t.title}
                  {t.assigneeId && userById(t.assigneeId) ? ` · ${userById(t.assigneeId)!.name}` : ''}
                </span>
                {t.badge && <span className="bt-badge">{t.badge}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {message.usedMemoryIds && message.usedMemoryIds.length > 0 && <MemoryRefs ids={message.usedMemoryIds} />}
      {message.actions && message.actions.length > 0 && (
        <div className="msg-actions">
          {message.actions.map((a) => ({ ...a, label: actionLabel(a, message.actions!) })).map((a) =>
            a.status === 'needs_confirmation' ? (
              <span key={a.id} className="action-confirm">
                <button type="button" className="action-chip primary" onClick={() => onAction?.(message.id, a, 'confirm')}>
                  적용
                </button>
                <button type="button" className="action-chip" onClick={() => onAction?.(message.id, a, 'cancel')}>
                  취소
                </button>
              </span>
            ) : a.status && ACTION_DONE[a.status] ? (
              <span key={a.id} className={`action-chip done ${a.status}`}>
                {a.label} · {ACTION_DONE[a.status]}
              </span>
            ) : (
              <button key={a.id} type="button" className="action-chip" title={a.summary} disabled={a.status === 'running'} onClick={() => onAction?.(message.id, a, 'run')}>
                {a.status === 'running' ? `${a.label}…` : a.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

function ToolChip({ run }: { run: ToolRun }) {
  return (
    <span className={`tool-chip ${run.state}`}>
      {run.state === 'running' ? <span className="tool-spin" /> : run.state === 'done' ? <Icon name="check" size={11} strokeWidth={2.6} /> : <span aria-hidden>!</span>}
      {run.state === 'running' ? toolBase(run.label) : run.state === 'done' ? `${toolBase(run.label)} 완료` : `${toolBase(run.label)} 실패`}
    </span>
  );
}

/** tools of the turn in flight: chips above the answer, all kept until the turn ends */
export function ToolChips({ runs }: { runs: ToolRun[] }) {
  if (!runs.length) return null;
  return (
    <div className="tool-chips" aria-label="Agent가 사용한 도구">
      {runs.map((r, i) => (
        <ToolChip key={`${r.name}-${i}`} run={r} />
      ))}
    </div>
  );
}

/** finished reply: "도구 2개 사용", expands to the chips */
function UsedTools({ runs }: { runs: ToolRun[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="tools-used">
      <button type="button" className="tools-used-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        도구 {runs.length}개 사용
        {runs.some((r) => r.state === 'error') ? ' · 1개 이상 실패' : ''}
        <Icon name={open ? 'chevronUp' : 'chevronDown'} size={11} />
      </button>
      {open && <ToolChips runs={runs} />}
    </div>
  );
}

/** what the Agent is doing while no answer text is in yet */
function statusOf(runs: ToolRun[]): { text: string; muted?: boolean } | null {
  const last = runs[runs.length - 1];
  if (!last) return null;
  if (last.state === 'running') return { text: last.label };
  if (last.state === 'error') return { text: '도구 실행 실패 · 계속 답변 중', muted: true };
  return { text: '답변 정리 중…' };
}

export function TypingBubble({ runs = [] }: { runs?: ToolRun[] }) {
  const status = statusOf(runs);
  return (
    <>
      <ToolChips runs={runs} />
      <div className="msg msg-agent msg-typing">
        <div className="bubble typing" aria-label="Agent가 입력 중">
          <span />
          <span />
          <span />
        </div>
        {status && (
          <span className={`tool-status ${status.muted ? 'muted-err' : ''}`} role="status">
            {status.text}
          </span>
        )}
      </div>
    </>
  );
}

export function ChatInput({ onSend, disabled }: { onSend: (t: string) => void; disabled?: boolean }) {
  const [value, setValue] = useState('');
  const submit = () => {
    const t = value.trim();
    if (!t || disabled) return;
    onSend(t);
    setValue('');
  };
  return (
    <form
      className="chat-input"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="메시지를 입력하세요..." aria-label="Agent에게 메시지" />
      <button type="submit" className="send-btn" disabled={!value.trim() || disabled} aria-label="전송">
        <Icon name="send" size={16} strokeWidth={2.4} />
      </button>
    </form>
  );
}

/** Full chat: used by the desktop right panel, the tablet slide-over and the mobile Agent tab. */
export function AgentChat({ onClose, showHeader = true, contextNote }: { onClose?: () => void; showHeader?: boolean; contextNote?: string }) {
  const { messages, typing, toolRuns, usedTools, streaming, send, runAction, activeId, hasOlder, loadingOlder, loadOlder } = useAgent();
  const { canChat, settings } = useLlm();
  const listRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const lastId = messages[messages.length - 1]?.id;
  const firstId = messages[0]?.id;
  const shownConv = useRef<string | null>(null);

  // new message at the bottom (or another conversation): stick to the bottom
  useEffect(() => {
    const el = listRef.current;
    if (!el || (!lastId && !typing)) return; // wait until the conversation's messages are in
    const switched = shownConv.current !== activeId;
    shownConv.current = activeId;
    el.scrollTo({ top: el.scrollHeight, behavior: switched ? 'auto' : 'smooth' });
  }, [lastId, typing, activeId, toolRuns.length, toolRuns[toolRuns.length - 1]?.state, streaming.length > 0 ? Math.floor(streaming.length / 80) : 0]);

  // older page prepended: keep what the user was looking at in place
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && anchor.current) {
      el.scrollTop = el.scrollHeight - anchor.current.height + anchor.current.top;
      anchor.current = null;
    }
  }, [firstId]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el || !hasOlder || loadingOlder || el.scrollTop > 40) return;
    anchor.current = { height: el.scrollHeight, top: el.scrollTop };
    loadOlder();
  };
  return (
    <section className="agent-chat" aria-label="Agent 채팅">
      {showHeader ? (
        <ChatHeader onClose={onClose} />
      ) : (
        <div className="chat-subbar">
          <ConversationTitle />
          <ConversationControls />
        </div>
      )}
      <div className="chat-list" ref={listRef} onScroll={onScroll}>
        {loadingOlder && (
          <div className="chat-older" role="status" aria-label="이전 메시지 불러오는 중">
            <span className="spinner" />
          </div>
        )}
        {contextNote && <p className="chat-context">{contextNote}</p>}
        {messages.length === 0 && !typing && (
          <div className="msg msg-agent">
            <div className="bubble">
              <p>새 대화를 시작했어요. 무엇을 도와드릴까요?</p>
            </div>
          </div>
        )}
        {messages.map((m) => (
          <MessageBubble key={m.id} message={m} onAction={runAction} tools={usedTools[m.id]} />
        ))}
        {typing &&
          (streaming ? (
            <div className="msg msg-agent">
              <ToolChips runs={toolRuns} />
              <div className="bubble">
                <Markdown text={streaming} streaming />
              </div>
            </div>
          ) : (
            <TypingBubble runs={toolRuns} />
          ))}
      </div>
      <div className="chat-footer">
        {canChat ? (
          <ChatInput onSend={send} disabled={typing} />
        ) : settings ? (
          <div className="chat-unconfigured">
            <Link to="/settings/llm">설정 &gt; LLM</Link> 에서 모델을 연결하세요
          </div>
        ) : null}
      </div>
    </section>
  );
}

function ConversationTitle() {
  const { conversations, activeId } = useAgent();
  return <span className="chat-subbar-title">{conversations.find((c) => c.id === activeId)?.title ?? '대화'}</span>;
}
