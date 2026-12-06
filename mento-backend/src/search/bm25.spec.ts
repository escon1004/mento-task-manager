import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { DEFAULT_BM25, documentVector, hashToken, highlightRanges, makeSnippet, queryVector, tokenize } from './bm25';

describe('tokenize', () => {
  it('ko_bigram: Hangul → overlapping bigrams, Latin/digits → words, lowercase', () => {
    assert.deepEqual(tokenize('결제 오류 API v2'), ['결제', '오류', 'api', 'v2']);
    assert.deepEqual(tokenize('로그인화면'), ['로그', '그인', '인화', '화면']);
    assert.deepEqual(tokenize('QA 일정'), ['일정', 'qa']);
    assert.deepEqual(tokenize('알'), ['알']);
  });
  it('whitespace: words', () => {
    assert.deepEqual(tokenize('결제 오류, API!', 'whitespace'), ['결제', '오류', 'api']);
  });
});

describe('hashToken', () => {
  it('is stable unsigned 32-bit', () => {
    const h = hashToken('결제');
    assert.equal(h, hashToken('결제'));
    assert.ok(Number.isInteger(h) && h >= 0 && h <= 0xffffffff);
    assert.notEqual(hashToken('결제'), hashToken('오류'));
  });
});

describe('documentVector', () => {
  it('applies BM25 TF saturation', () => {
    const v = documentVector('결제 결제', 'ko_bigram', { ...DEFAULT_BM25, avgLen: 2 });
    // one token, tf=2, len=2=avgLen → 2·2.2/(2+1.2) = 1.375
    assert.deepEqual(v.indices, [hashToken('결제')]);
    assert.equal(v.values[0], 1.375);
  });
  it('longer documents get smaller weights for the same tf', () => {
    const short = documentVector('결제');
    const long = documentVector('결제 ' + '기타 '.repeat(100));
    const i = hashToken('결제');
    assert.ok(short.values[short.indices.indexOf(i)] > long.values[long.indices.indexOf(i)]);
  });
  it('indices sorted, values > 0', () => {
    const v = documentVector('로그인 화면 개발 login');
    assert.deepEqual([...v.indices].sort((a, b) => a - b), v.indices);
    assert.ok(v.values.every((x) => x > 0));
  });
});

describe('queryVector', () => {
  it('weights 1 per distinct token', () => {
    const v = queryVector('결제 결제 오류');
    assert.equal(v.indices.length, 2);
    assert.deepEqual(v.values, [1, 1]);
  });
});

describe('snippets', () => {
  it('highlights query tokens', () => {
    assert.deepEqual(highlightRanges('결제 오류 재현', '결제 오류'), [
      [0, 2],
      [3, 5],
    ]);
  });
  it('snippet offsets point at the match', () => {
    const text = '앞부분 '.repeat(30) + '결제 오류 재현 완료';
    const { snippet, highlights } = makeSnippet(text, '결제');
    assert.equal(snippet.slice(highlights[0][0], highlights[0][1]), '결제');
  });
});
