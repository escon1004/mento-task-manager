import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RequestContext } from './backend.js';
import { analysisTools } from './tools/analysis.js';
import { Ctx, fail, ok } from './tools/common.js';
import { manageTools } from './tools/manage.js';
import { readTools } from './tools/read.js';
import type { ToolDef } from './tools/types.js';
import { applyTools, writeTools } from './tools/write.js';

export const allTools: ToolDef[] = [...readTools, ...writeTools, ...manageTools, ...applyTools, ...analysisTools];

const AGENT_INSTRUCTIONS =
  'Mento 프로젝트 관리 도구입니다. 먼저 get_context로 오늘 날짜와 프로젝트를 확인하세요. 숫자(진행률, 지연 일수, 건수)는 도구가 준 값을 그대로 쓰고 직접 계산하지 마세요. 변경 도구는 제안(proposalId)만 만들고, 실제 반영은 사용자 확인 후에만 됩니다.';
const DIRECT_INSTRUCTIONS =
  'Mento 프로젝트 관리 도구입니다. 먼저 get_context로 오늘 날짜와 로그인한 사용자를 확인하고, 프로젝트는 list_projects로 찾아 projectId를 넘기세요. ' +
  '숫자(진행률, 지연 일수, 건수)는 도구가 준 값을 그대로 쓰세요. ' +
  '변경 도구(create_project, create_task, update_task, add_checklist_items, add_project_member, update_task_status, toggle_checklist_item, propose_reschedule, notify_assignee)는 제안(proposalId)만 만듭니다. ' +
  '제안의 summary·changes·warnings를 사용자에게 보여 주고, 사용자가 동의하면 apply_proposal(proposalId)로 반영하세요. 제안은 15분 뒤 만료되고 한 번만 적용됩니다. ' +
  '새로 만든 프로젝트에 Task를 넣으려면 apply 결과의 created[].id를 projectId로 쓰세요.';

/** One server per HTTP request (stateless): the request's user token is bound into every tool call. */
export function createServer(req: RequestContext): McpServer {
  const server = new McpServer(
    { name: 'mento-mcp', version: '0.1.0' },
    {
      instructions: req.direct ? DIRECT_INSTRUCTIONS : AGENT_INSTRUCTIONS,
    },
  );
  for (const t of allTools) {
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: (req.direct && t.directDescription) || t.description,
        inputSchema: t.input,
        annotations: {
          title: t.title,
          readOnlyHint: t.readOnly,
          // apply_* really changes data: clients then ask the user before calling it (the confirm step on /mcp/direct)
          destructiveHint: !!t.confirmOnly,
          idempotentHint: t.readOnly,
          openWorldHint: false,
        },
        _meta: { 'mento/kind': t.readOnly ? 'read' : t.confirmOnly ? 'apply' : 'proposal' },
      },
      async (args: any) => {
        const started = Date.now();
        try {
          const result = await t.run(new Ctx(req), args ?? {});
          if (process.env.LOG_LEVEL !== 'silent') console.log(`[mcp] req=${req.requestId} tool ${t.name} ok ${Date.now() - started}ms`);
          return ok(result);
        } catch (e: any) {
          if (process.env.LOG_LEVEL !== 'silent') console.log(`[mcp] req=${req.requestId} tool ${t.name} error ${e?.code ?? ''} ${Date.now() - started}ms`);
          return fail(e);
        }
      },
    );
  }
  return server;
}
