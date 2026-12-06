import { proposalAction } from './cards.js';
import { log } from './log.js';
import { McpSession } from './mcp.js';
import type { AgentAction } from './types.js';

export interface ActionRequest {
  projectId: string;
  requestId?: string;
  confirm: boolean;
  /** The action object exactly as the agent returned it in done.message.actions. */
  action: AgentAction;
}

export interface ActionResponse {
  status: 'done' | 'needs_confirmation' | 'failed';
  message: { content: string; tasks: []; actions: AgentAction[]; model: null };
  changes: NonNullable<AgentAction['changes']>;
}

const reply = (status: ActionResponse['status'], content: string, actions: AgentAction[] = [], changes: ActionResponse['changes'] = []): ActionResponse => ({
  status,
  message: { content, tasks: [], actions, model: null },
  changes,
});
const errMsg = (r: { data: any; text: string }) => String(r.data?.error?.message ?? r.text).replace(/^\[\w+\]\s*/, '');

async function apply(token: string, req: ActionRequest, proposalId: string) {
  // X-Mento-Confirm marks the confirm path; MCP refuses apply_* without it.
  const s = new McpSession({ token, projectId: req.projectId, requestId: req.requestId!, confirmProposalId: proposalId });
  try {
    return await s.call('apply_proposal', { proposalId });
  } finally {
    await s.close();
  }
}

/**
 * Backend POST /projects/{id}/agent/actions/{actionId} → agent POST /v1/actions.
 * Stateless: the backend sends back the stored action object.
 */
export async function runAction(token: string, req: ActionRequest): Promise<ActionResponse> {
  const a = req.action;
  log(req.requestId!, `action ${a.type} confirm=${req.confirm}`);

  if (a.type === 'apply_proposal' && a.proposalId) {
    if (!req.confirm) return reply('needs_confirmation', a.summary ?? '이 변경을 적용할까요?', [a], a.changes ?? []);
    const r = await apply(token, req, a.proposalId);
    if (r.isError) return reply('failed', `적용하지 못했어요: ${errMsg(r)}`, [], a.changes ?? []);
    const ok = r.data.status === 'done';
    return reply(ok ? 'done' : 'failed', ok ? `적용했어요. ${r.data.summary}` : `일부만 적용됐어요: ${r.data.message}`, [], a.changes ?? []);
  }

  const s = new McpSession({ token, projectId: req.projectId, requestId: req.requestId! });
  try {
    if (a.type === 'propose_reschedule' && a.params?.taskId) {
      // Schedule changes always go through a confirm card first (API_REQUEST §13.3).
      const r = await s.call('propose_reschedule', { taskId: a.params.taskId });
      if (r.isError) return reply('failed', `일정 조정안을 만들 수 없어요: ${errMsg(r)}`);
      const card = proposalAction(r.data);
      const lines = r.data.changes.map((c: any) => `- ${c.taskTitle} ${c.field} ${c.from ?? '없음'} → ${c.to ?? '없음'}`);
      return reply('needs_confirmation', [`${r.data.summary}`, ...lines, ...r.data.warnings.map((w: string) => `⚠ ${w}`), '적용할까요?'].join('\n'), [card], r.data.changes);
    }

    if (a.type === 'notify_assignees' && a.params?.taskIds?.length) {
      const proposals: any[] = [];
      for (const taskId of a.params.taskIds.slice(0, 10)) {
        const t = await s.call('get_task', { taskId, include: [] });
        if (t.isError) return reply('failed', `알림을 준비하지 못했어요: ${errMsg(t)}`);
        const message = t.data.isDelayed
          ? `'${t.data.title}'이(가) ${t.data.badge} 지연 중이에요. 진행 상황과 예상 완료일을 공유해 주세요.`
          : `'${t.data.title}' 진행 상황을 공유해 주세요.`;
        const p = await s.call('notify_assignee', { taskId, message });
        if (p.isError) return reply('failed', `알림을 보낼 수 없어요: ${errMsg(p)}`);
        proposals.push(p.data);
      }
      const changes = proposals.flatMap((p) => p.changes);
      if (!req.confirm) return reply('needs_confirmation', `담당자 ${proposals.length}명에게 알림을 보낼까요?`, proposals.map(proposalAction), changes);
      // Pressing the chip with confirm:true is the confirmation for notifications.
      const sent: string[] = [];
      for (const p of proposals) {
        const r = await apply(token, req, p.proposalId);
        if (r.isError || r.data.status !== 'done') return reply('failed', `알림을 일부만 보냈어요: ${r.isError ? errMsg(r) : r.data.message}`, [], changes);
        sent.push(p.changes[0].to.name);
      }
      return reply('done', `${sent.join(', ')} 님에게 알림을 보냈어요.`, [], changes);
    }
  } finally {
    await s.close();
  }
  return reply('failed', '알 수 없는 동작이에요');
}
