import type { ZodRawShape } from 'zod';
import type { Ctx } from './common.js';

export interface ToolDef {
  name: string;
  title: string;
  /** Includes a "when to use it" example question. */
  description: string;
  input: ZodRawShape;
  readOnly: boolean;
  /** apply_* tools: callable only on the confirm path, hidden from the LLM by the agent. */
  confirmOnly?: boolean;
  /** Description used on /mcp/direct (external clients call apply_* themselves after the user approves). */
  directDescription?: string;
  run(c: Ctx, args: any): Promise<unknown>;
}
