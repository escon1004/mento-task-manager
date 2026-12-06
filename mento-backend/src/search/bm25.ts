/**
 * BM25 sparse vectors computed in TypeScript (pure functions, no I/O).
 * Qdrant stores them in the `sparse` named vector with `modifier: idf`, so IDF is applied server-side;
 * we only provide the TF-saturation part: tf·(k1+1) / (tf + k1·(1 − b + b·len/avgLen)).
 *
 * Tokenizers (swappable):
 *  - ko_bigram  : lowercase; Hangul runs → overlapping 2-char tokens (a 1-char run stays as is);
 *                 Latin letters / digits → whole words
 *  - whitespace : lowercase words split on whitespace/punctuation
 */
export type Tokenizer = 'ko_bigram' | 'whitespace';

export interface Bm25Params {
  k1: number;
  b: number;
  avgLen: number;
}
export const DEFAULT_BM25: Bm25Params = { k1: 1.2, b: 0.75, avgLen: 40 };

export interface SparseVector {
  indices: number[];
  values: number[];
}

const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힯]+/g;
const LATIN_DIGIT = /[a-z0-9]+/g;

export function tokenize(text: string, tokenizer: Tokenizer = 'ko_bigram'): string[] {
  const s = text.normalize('NFC').toLowerCase();
  if (tokenizer === 'whitespace') return s.split(/[\s.,·:;!?'"()[\]{}<>/\\|~`@#$%^&*+=_-]+/u).filter(Boolean);
  const out: string[] = [];
  for (const run of s.match(HANGUL) ?? []) {
    if (run.length === 1) out.push(run);
    else for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
  }
  for (const w of s.match(LATIN_DIGIT) ?? []) out.push(w);
  return out;
}

/** FNV-1a 32-bit → unsigned int (Qdrant sparse indices are u32). */
export function hashToken(token: string): number {
  let h = 0x811c9dc5;
  for (const ch of new TextEncoder().encode(token)) {
    h ^= ch;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** term frequencies by token id (hash collisions are summed) */
function termFreqs(tokens: string[]): Map<number, number> {
  const tf = new Map<number, number>();
  for (const t of tokens) {
    const id = hashToken(t);
    tf.set(id, (tf.get(id) ?? 0) + 1);
  }
  return tf;
}

const toSparse = (m: Map<number, number>): SparseVector => {
  const indices = [...m.keys()].sort((a, b) => a - b);
  return { indices, values: indices.map((i) => m.get(i)!) };
};

/** Document vector: BM25 TF saturation per token. */
export function documentVector(text: string, tokenizer: Tokenizer = 'ko_bigram', p: Bm25Params = DEFAULT_BM25): SparseVector {
  const tokens = tokenize(text, tokenizer);
  const len = tokens.length;
  const norm = p.k1 * (1 - p.b + (p.b * len) / p.avgLen);
  const tf = termFreqs(tokens);
  const out = new Map<number, number>();
  for (const [id, f] of tf) out.set(id, Number(((f * (p.k1 + 1)) / (f + norm)).toFixed(6)));
  return toSparse(out);
}

/** Query vector: each distinct token weight 1 (IDF comes from Qdrant). */
export function queryVector(text: string, tokenizer: Tokenizer = 'ko_bigram'): SparseVector {
  const m = new Map<number, number>();
  for (const t of tokenize(text, tokenizer)) m.set(hashToken(t), 1);
  return toSparse(m);
}

/**
 * Highlight ranges [start, end) of query tokens inside `text` (case-insensitive), merged.
 * Used to build snippets in the backend.
 */
export function highlightRanges(text: string, query: string, tokenizer: Tokenizer = 'ko_bigram'): [number, number][] {
  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const tok of new Set(tokenize(query, tokenizer))) {
    let i = lower.indexOf(tok);
    while (i >= 0) {
      ranges.push([i, i + tok.length]);
      i = lower.indexOf(tok, i + 1);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

/** ~`width` chars around the first highlight, with offsets re-based to the snippet. */
export function makeSnippet(text: string, query: string, tokenizer: Tokenizer = 'ko_bigram', width = 60) {
  const hl = highlightRanges(text, query, tokenizer);
  if (!hl.length) return { snippet: text.length > width ? text.slice(0, width) + '…' : text, highlights: [] as [number, number][], matched: false };
  const center = hl[0][0];
  let start = Math.max(0, center - Math.floor(width / 3));
  const end = Math.min(text.length, start + width);
  start = Math.max(0, end - width);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  const snippet = prefix + text.slice(start, end) + suffix;
  const highlights = hl
    .filter(([s, e]) => s < end && e > start)
    .map(([s, e]) => [Math.max(s, start) - start + prefix.length, Math.min(e, end) - start + prefix.length] as [number, number]);
  return { snippet, highlights, matched: true };
}
