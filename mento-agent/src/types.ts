/** Request the backend proxy sends to POST /v1/messages (master spec "Agent 구현 · 대화 · 메모리"). */
export interface AgentRequest {
  conversationId: string | null;
  projectId: string;
  requestId?: string;
  content: string;
  user: { id: string; name: string; role: 'admin' | 'manager' | 'member' | 'viewer'; canProjectMemory: boolean };
  /** most recent 20, oldest first; no tool results */
  history: HistoryMessage[];
  summary: string | null;
  needsSummary: boolean;
  /** top 5, pre-searched by the backend; [] when long-term memory is off */
  memories: Memory[];
}

export interface HistoryMessage {
  role: 'user' | 'agent';
  content: string;
  tasks?: TaskCard[];
  actions?: AgentAction[];
}

export interface Memory {
  id: string;
  scope: 'user' | 'project';
  text: string;
}

/** API_REQUEST §13.1 task card. */
export interface TaskCard {
  taskId: string;
  title: string;
  assigneeId: string | null;
  badge: string | null;
}

/**
 * Suggestion chip / confirm card. Self-contained: the backend stores it with the message and
 * sends it back unchanged to POST /v1/actions, so the agent keeps no state.
 */
export interface AgentAction {
  id: string;
  type: 'propose_reschedule' | 'notify_assignees' | 'apply_proposal';
  label: string;
  /** apply_proposal only */
  proposalId?: string;
  kind?: string;
  summary?: string;
  changes?: Array<{ taskId: string | null; taskTitle?: string | null; field: string; from: unknown; to: unknown }>;
  warnings?: string[];
  /** chips only */
  params?: { taskId?: string; taskIds?: string[] };
}

export interface MemoryCandidate {
  scope: 'user' | 'project';
  kind: 'preference' | 'decision' | 'fact';
  text: string;
}

export interface DoneBody {
  message: { content: string; tasks: TaskCard[]; actions: AgentAction[]; model: string };
  newSummary?: string | null;
  memoryCandidates: MemoryCandidate[];
  usedMemoryIds: string[];
  usage: { inputTokens: number; outputTokens: number };
}

export interface ToolRecord {
  name: string;
  args: Record<string, unknown>;
  isError: boolean;
  data: any;
}

/** SSE sink: delta / tool / error / done. */
export interface Emitter {
  delta(text: string): void;
  tool(name: string, status: 'running' | 'done' | 'error'): void;
}
