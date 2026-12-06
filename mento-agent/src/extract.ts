import type { ChatOpenAI } from '@langchain/openai';
import { z } from 'zod';
import { log } from './log.js';
import type { AgentRequest, MemoryCandidate } from './types.js';

type Usage = { inputTokens: number; outputTokens: number };

const addUsage = (usage: Usage, msg: any) => {
  const u = msg?.usage_metadata;
  if (u) {
    usage.inputTokens += u.input_tokens ?? 0;
    usage.outputTokens += u.output_tokens ?? 0;
  }
};

const transcript = (req: AgentRequest, answer: string) =>
  [...req.history.map((h) => `${h.role === 'user' ? '사용자' : 'Agent'}: ${h.content}`), `사용자: ${req.content}`, `Agent: ${answer}`].join('\n');

/** Rolling summary (≤ 10 lines) of the existing summary + this window + the new turn. */
export async function summarize(model: ChatOpenAI, req: AgentRequest, answer: string, usage: Usage): Promise<string | null> {
  try {
    const res = await model.invoke([
      {
        role: 'system',
        content:
          '대화 요약가야. 기존 요약과 대화를 합쳐 10줄 이하 한국어 요약을 만들어. 사용자가 관심 있는 Task·사람·결정·남은 할 일 위주로, 숫자는 대화에 나온 그대로. 요약 본문만 출력해.',
      },
      { role: 'user', content: `기존 요약:\n${req.summary ?? '(없음)'}\n\n대화:\n${transcript(req, answer)}` },
    ]);
    addUsage(usage, res);
    const text = typeof res.content === 'string' ? res.content : res.content.map((c: any) => c.text ?? '').join('');
    return text.trim().split('\n').slice(0, 10).join('\n') || null;
  } catch (e: any) {
    log(req.requestId!, `summary failed: ${e?.message ?? e}`);
    return null;
  }
}

const MemorySchema = z.object({
  memories: z
    .array(
      z.object({
        scope: z.enum(['user', 'project']).describe('user: 이 사용자 개인의 선호·습관, project: 프로젝트 팀 전체에 해당하는 결정·사실'),
        kind: z.enum(['preference', 'decision', 'fact']),
        text: z.string().describe('한 문장, 누가/무엇을 분명히 (예: "결제 API는 1월 말까지 박민수가 맡기로 함")'),
      }),
    )
    .describe('저장할 기억. 없으면 빈 배열'),
  usedMemoryIds: z.array(z.string()).describe('답변에 실제로 쓴 참고 기억의 id'),
});

// Personal / secret data must never become a memory.
const SENSITIVE = [
  /\b\d{2,3}[-.\s]?\d{3,4}[-.\s]?\d{4}\b/, // phone
  /[\w.+-]+@[\w-]+\.[\w.]+/, // email
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/, // api keys
  /\b[A-Za-z0-9_-]{32,}\b/, // long tokens
  /비밀번호|패스워드|password|api\s*key|토큰|주민|계좌|카드\s*번호/i,
];

export function sanitizeCandidates(list: MemoryCandidate[], user: AgentRequest['user']): MemoryCandidate[] {
  const allowProject = user.canProjectMemory && user.role !== 'viewer';
  const seen = new Set<string>();
  const out: MemoryCandidate[] = [];
  for (const m of list) {
    const text = m.text?.trim();
    if (!text || text.length > 300 || SENSITIVE.some((r) => r.test(text))) continue;
    const scope = m.scope === 'project' && allowProject ? 'project' : 'user';
    const key = `${scope}:${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ scope, kind: m.kind, text });
  }
  return out.slice(0, 5);
}

/** One structured-output call to the same model after the answer. */
export async function extractMemories(model: ChatOpenAI, req: AgentRequest, answer: string, usage: Usage) {
  const empty = { candidates: [] as MemoryCandidate[], usedMemoryIds: [] as string[] };
  try {
    const structured = model.withStructuredOutput(MemorySchema, { name: 'save_memories', method: 'functionCalling', includeRaw: true });
    const res: any = await structured.invoke([
      {
        role: 'system',
        content: [
          '대화에서 다음 대화에도 쓸모 있을 장기 기억만 골라. 대부분의 턴에는 저장할 게 없으니 빈 배열이 정상이야.',
          '저장할 것: 사용자의 선호(보고 방식, 관심사), 팀의 결정 사항, 반복해서 쓰일 사실(담당 관계, 정책).',
          '저장하지 말 것: 도구로 언제든 다시 조회되는 현재 수치(진행률, 지연 일수, 건수), 이번 대화에서만 의미 있는 일시적인 내용, 비밀번호·키·전화번호·이메일 같은 개인정보.',
          req.user.canProjectMemory && req.user.role !== 'viewer'
            ? '팀 전체에 해당하는 결정·사실은 scope=project, 개인 선호는 scope=user.'
            : '모든 기억은 scope=user로만 저장해.',
          '참고 기억 목록 중 답변에 실제로 쓴 것의 id를 usedMemoryIds에 넣어.',
        ].join('\n'),
      },
      {
        role: 'user',
        content: `참고 기억:\n${req.memories.map((m) => `- [${m.id}] ${m.text}`).join('\n') || '(없음)'}\n\n대화:\n${transcript(req, answer)}`,
      },
    ]);
    addUsage(usage, res.raw);
    const parsed = res.parsed as z.infer<typeof MemorySchema> | null;
    if (!parsed) return empty;
    const known = new Set(req.memories.map((m) => m.id));
    return {
      candidates: sanitizeCandidates(parsed.memories ?? [], req.user),
      usedMemoryIds: (parsed.usedMemoryIds ?? []).filter((id) => known.has(id)),
    };
  } catch (e: any) {
    log(req.requestId!, `memory extraction failed: ${e?.message ?? e}`);
    return empty;
  }
}
