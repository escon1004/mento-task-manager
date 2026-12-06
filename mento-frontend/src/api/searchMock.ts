/**
 * Mock of the backend's Qdrant hybrid search (GET /projects/{id}/tasks/search).
 * keyword = BM25-like sparse match on tokens, semantic = a tiny "concept" table standing in for
 * dense embeddings, hybrid = RRF of both rankings. Only the response shape matters to the UI.
 */
import type { SearchField, SearchMode, SearchTokenizer, Task, TaskSearchItem, TaskSearchMatch } from './types';

/* ---- extra searchable text the seed tasks don't carry (descriptions, comments) ---- */
export const taskDescriptions: Record<string, string> = {
  t1: '이해관계자 인터뷰로 앱 리뉴얼 요구사항을 정리해요',
  t2: '카드·간편결제 정책과 환불 기준을 정리해요',
  t3: '컬러·타이포·컴포넌트 규칙을 한 곳에 모아요',
  t4: '온보딩 3단계에 들어갈 일러스트를 만들어요',
  t5: '회원·주문·결제 테이블 구조를 설계해요',
  t6: '인증·결제 API를 앱과 연결하고 오류 응답 형식을 맞춰요',
  t7: '대시보드의 라인·도넛 차트를 개발해요',
  t8: '이메일·소셜 로그인 화면을 개발해요',
  t9: '푸시 알림 발송 서버를 구축해요',
  t10: '주요 흐름별 QA 시나리오를 작성해요',
  t11: '전체 기능 통합 테스트를 진행해요',
};

export interface MockComment {
  id: string;
  userId: string;
  text: string;
}
export const taskComments: Record<string, MockComment[]> = {
  t6: [
    { id: 'cm1', userId: 'u2', text: '결제 오류 재현 완료, 승인 실패 로그 첨부했어요' },
    { id: 'cm2', userId: 'u1', text: 'PG사 테스트 키 받았어요. 내일부터 연동 가능해요' },
  ],
  t10: [{ id: 'cm3', userId: 'u5', text: '카드 승인 실패 케이스도 시나리오에 넣을게요' }],
  t8: [{ id: 'cm4', userId: 'u3', text: '소셜 로그인 버튼 위치는 디자인 확인 부탁드려요' }],
  t3: [{ id: 'cm5', userId: 'u4', text: '버튼 컴포넌트 상태 정리 완료했어요' }],
  t2: [{ id: 'cm6', userId: 'u1', text: '환불 규정은 법무 검토 후 확정할게요' }],
  t9: [{ id: 'cm7', userId: 'u2', text: '푸시 발송 큐는 지연 없이 처리되도록 구성할게요' }],
};

/* ---- tokenizers ---- */
const words = (s: string) => s.toLowerCase().split(/[\s,.·:;!?'"()[\]/]+/).filter(Boolean);
export function tokenize(q: string, tokenizer: SearchTokenizer): string[] {
  const ws = words(q);
  if (tokenizer === 'whitespace') return [...new Set(ws)];
  const out: string[] = [];
  for (const w of ws) {
    if (w.length <= 2) out.push(w);
    else for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2));
  }
  return [...new Set(out)];
}

/* ---- "embeddings": words in the same group are close ---- */
const CONCEPTS = [
  ['결제', '승인', '카드', 'pg', '환불', '정산', '간편결제', '주문'],
  ['오류', '실패', '에러', '버그', '장애', '결함'],
  ['로그인', '인증', '회원가입', '소셜', '비밀번호'],
  ['알림', '푸시', '발송'],
  ['디자인', '컬러', '타이포', '일러스트', '컴포넌트', '시안'],
  ['테스트', 'qa', '시나리오', '검증', '회귀'],
  ['지연', '연장', '일정'],
  ['api', '연동', '연결', '서버'],
  ['차트', '대시보드', '그래프'],
];
const conceptOf = (w: string) => CONCEPTS.find((g) => g.some((t) => w.includes(t) || (w.length >= 2 && t.includes(w))));

interface Hit {
  score: number;
  highlights: [number, number][];
}

function findAll(text: string, term: string): [number, number][] {
  const out: [number, number][] = [];
  const lower = text.toLowerCase();
  let i = lower.indexOf(term);
  while (term && i !== -1) {
    out.push([i, i + term.length]);
    i = lower.indexOf(term, i + term.length);
  }
  return out;
}

function sparseHit(text: string, tokens: string[], tokenizer: SearchTokenizer): Hit | null {
  if (!tokens.length) return null;
  const hl: [number, number][] = [];
  let matched = 0;
  for (const tok of tokens) {
    let found: [number, number][];
    if (tokenizer === 'whitespace') {
      // a token matches a word that starts with it (Korean particles: 결제를, 오류가)
      found = findAll(text, tok).filter(([s]) => s === 0 || /[\s,.·:;!?'"()[\]/]/.test(text[s - 1]));
    } else found = findAll(text, tok);
    if (found.length) {
      matched++;
      hl.push(...found);
    }
  }
  return matched ? { score: matched / tokens.length, highlights: hl } : null;
}

function denseHit(text: string, queryWords: string[]): Hit | null {
  if (!queryWords.length) return null;
  const hl: [number, number][] = [];
  let matched = 0;
  for (const w of queryWords) {
    const g = conceptOf(w);
    const terms = g ?? [w];
    const found = terms.flatMap((t) => findAll(text, t));
    if (found.length) {
      matched++;
      hl.push(...found);
    }
  }
  return matched ? { score: (matched / queryWords.length) * 0.9, highlights: hl } : null;
}

/** trims long text around the first highlight and shifts offsets */
function snippetOf(text: string, highlights: [number, number][], width = 34): Pick<TaskSearchMatch, 'snippet' | 'highlights'> {
  const merged = mergeRanges(highlights);
  if (text.length <= width || !merged.length) return { snippet: text, highlights: merged };
  const first = merged[0][0];
  const start = Math.max(0, Math.min(first - 6, text.length - width));
  const end = Math.min(text.length, start + width);
  const pre = start > 0 ? '…' : '';
  const post = end < text.length ? '…' : '';
  const shift = pre.length - start;
  return {
    snippet: pre + text.slice(start, end) + post,
    highlights: merged.filter(([s, e]) => s >= start && e <= end).map(([s, e]) => [s + shift, e + shift] as [number, number]),
  };
}
function mergeRanges(r: [number, number][]): [number, number][] {
  const s = [...r].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
    else out.push([...x] as [number, number]);
  }
  return out;
}

interface Doc {
  field: SearchField;
  text: string;
  activityId?: string;
  weight: number;
}
function docsOf(t: Task, sources: { task: boolean; checklist: boolean; comment: boolean }): Doc[] {
  const d: Doc[] = [];
  if (sources.task) {
    d.push({ field: 'title', text: t.title, weight: 1.2 });
    if (taskDescriptions[t.id]) d.push({ field: 'description', text: taskDescriptions[t.id], weight: 1 });
  }
  if (sources.checklist) t.checklist.forEach((c) => d.push({ field: 'checklist', text: c.text, weight: 0.9 }));
  if (sources.comment) {
    (taskComments[t.id] ?? []).forEach((c) => d.push({ field: 'comment', text: c.text, activityId: c.id, weight: 1 }));
    t.activity.forEach((a) => d.push({ field: 'comment', text: a.text, activityId: a.id, weight: 0.8 }));
  }
  return d;
}

export interface EngineOptions {
  mode: SearchMode;
  tokenizer: SearchTokenizer;
  sources: { task: boolean; checklist: boolean; comment: boolean };
  candidates: number;
  limit: number;
}

export function runSearch(tasks: Task[], q: string, o: EngineOptions): TaskSearchItem[] {
  const tokens = tokenize(q, o.tokenizer);
  const qWords = words(q);
  type Scored = { t: Task; score: number; matches: (TaskSearchMatch & { _s: number })[] };
  const sparse: Scored[] = [];
  const dense: Scored[] = [];

  for (const t of tasks) {
    const docs = docsOf(t, o.sources);
    const best = (fn: (d: Doc) => Hit | null) => {
      let top = 0;
      const ms: (TaskSearchMatch & { _s: number })[] = [];
      for (const d of docs) {
        const h = fn(d);
        if (!h) continue;
        const s = h.score * d.weight;
        top = Math.max(top, s);
        ms.push({ field: d.field, ...snippetOf(d.text, h.highlights), ...(d.activityId ? { activityId: d.activityId } : {}), _s: s });
      }
      return top ? { t, score: top, matches: ms.sort((a, b) => b._s - a._s) } : null;
    };
    if (o.mode !== 'semantic') {
      const s = best((d) => sparseHit(d.text, tokens, o.tokenizer));
      if (s) sparse.push(s);
    }
    if (o.mode !== 'keyword') {
      const s = best((d) => denseHit(d.text, qWords));
      if (s) dense.push(s);
    }
  }
  sparse.sort((a, b) => b.score - a.score).splice(o.candidates);
  dense.sort((a, b) => b.score - a.score).splice(o.candidates);

  // reciprocal rank fusion (k = 60)
  const fused = new Map<string, { t: Task; rrf: number; sources: Set<'dense' | 'sparse'>; matches: (TaskSearchMatch & { _s: number })[] }>();
  const add = (list: Scored[], src: 'dense' | 'sparse') =>
    list.forEach((s, i) => {
      const e = fused.get(s.t.id) ?? { t: s.t, rrf: 0, sources: new Set(), matches: [] };
      e.rrf += 1 / (60 + i + 1);
      e.sources.add(src);
      // keyword matches carry exact highlights, so they win the snippet slot
      e.matches = src === 'sparse' ? [...s.matches, ...e.matches] : [...e.matches, ...s.matches];
      fused.set(s.t.id, e);
    });
  add(sparse, 'sparse');
  add(dense, 'dense');

  const max = 2 / 61;
  return [...fused.values()]
    .sort((a, b) => b.rrf - a.rrf)
    .slice(0, o.limit)
    .map((e) => {
      const seen = new Set<string>();
      const matches = e.matches
        .filter((m) => {
          const k = `${m.field}:${m.snippet}`;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .slice(0, 2)
        .map(({ _s, ...m }) => m);
      return { task: e.t, score: Math.round((e.rrf / max) * 1000) / 1000, sources: (['dense', 'sparse'] as const).filter((s) => e.sources.has(s)), matches };
    });
}
