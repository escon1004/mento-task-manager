import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { config } from './config.js';
import { log } from './log.js';

export interface ToolResult {
  name: string;
  args: Record<string, unknown>;
  isError: boolean;
  data: any;
  text: string;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

/** MCP session bound to one user request: the user's own token goes on every call. */
export class McpSession {
  private client: Client | null = null;
  readonly calls: ToolResult[] = [];

  constructor(
    private opts: { token: string; projectId: string; requestId: string; confirmProposalId?: string },
  ) {}

  private async connect() {
    if (this.client) return this.client;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.opts.token}`,
      'X-Mento-Project': this.opts.projectId,
      'X-Request-Id': this.opts.requestId,
    };
    if (this.opts.confirmProposalId) headers['X-Mento-Confirm'] = this.opts.confirmProposalId;
    const client = new Client({ name: 'mento-agent', version: '0.1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(config.mcpUrl), { requestInit: { headers } }));
    this.client = client;
    return client;
  }

  /** Tools the model may call: apply_* stay on the confirm path only. */
  async llmTools(): Promise<McpTool[]> {
    const c = await this.connect();
    const { tools } = await c.listTools();
    return (tools as McpTool[]).filter((t) => !t.name.startsWith('apply_') && t._meta?.['mento/kind'] !== 'apply');
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const c = await this.connect();
    const started = Date.now();
    let r: any;
    try {
      r = await c.callTool({ name, arguments: args });
    } catch (e: any) {
      r = { isError: true, content: [{ type: 'text', text: `[MCP_ERROR] 도구를 호출하지 못했어요: ${e?.message ?? e}` }] };
    }
    const text: string = r.content?.map((x: any) => x.text ?? '').join('\n') ?? '';
    let data = r.structuredContent;
    if (data === undefined) try { data = JSON.parse(text); } catch { data = null; }
    const result: ToolResult = { name, args, isError: !!r.isError, data, text };
    this.calls.push(result);
    log(this.opts.requestId, `mcp ${name} ${result.isError ? 'error ' + (data?.error?.code ?? '') : 'ok'} ${Date.now() - started}ms`);
    return result;
  }

  async close() {
    await this.client?.close().catch(() => {});
    this.client = null;
  }
}
