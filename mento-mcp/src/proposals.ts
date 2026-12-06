import { randomUUID } from 'node:crypto';
import { config } from './config.js';

export interface Change {
  taskId: string | null;
  taskTitle: string | null;
  field: string;
  from: unknown;
  to: unknown;
}

export interface BackendOp {
  method: 'POST' | 'PATCH';
  path: string;
  body: unknown;
  /** What this op creates, so the apply result can list new ids and link hints. */
  creates?: 'project' | 'task' | 'checklist_item' | 'member';
  /** Human label for the created thing (title, name, item text). */
  label?: string;
}

export interface Proposal {
  proposalId: string;
  kind:
    | 'update_task_status' | 'toggle_checklist_item' | 'create_task' | 'reschedule' | 'notify_assignee'
    | 'create_project' | 'update_task' | 'add_checklist_items' | 'add_project_member';
  /** null for create_project (the project does not exist yet). */
  projectId: string | null;
  userId: string;
  summary: string;
  changes: Change[];
  warnings: string[];
  ops: BackendOp[];
  createdAt: string;
  expiresAt: string;
  appliedAt: string | null;
}

/**
 * In-memory proposal store. Write tools only create proposals here; nothing reaches
 * the backend until apply_* runs on the user's confirmation.
 */
const store = new Map<string, Proposal>();

export function createProposal(p: Omit<Proposal, 'proposalId' | 'createdAt' | 'expiresAt' | 'appliedAt'>): Proposal {
  sweep();
  const now = Date.now();
  const proposal: Proposal = {
    ...p,
    proposalId: `prop_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + config.proposalTtlMs).toISOString(),
    appliedAt: null,
  };
  store.set(proposal.proposalId, proposal);
  return proposal;
}

export const getProposal = (id: string) => store.get(id) ?? null;

function sweep() {
  const now = Date.now();
  for (const [id, p] of store) if (Date.parse(p.expiresAt) + 60 * 60 * 1000 < now) store.delete(id);
}

/** What the model and the confirm card see (no raw backend ops). */
export const publicView = (p: Proposal) => ({
  proposalId: p.proposalId,
  kind: p.kind,
  projectId: p.projectId,
  summary: p.summary,
  changes: p.changes,
  warnings: p.warnings,
  requiresConfirmation: true,
  expiresAt: p.expiresAt,
  note: '아직 적용되지 않았어요. 사용자가 확인해야 반영됩니다 (apply_proposal).',
});
