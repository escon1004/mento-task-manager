import type { SearchField, SearchMode, TaskSearchItem, TaskSearchMatch } from '../../api/types';
import './search.css';

export const MODE_LABEL: Record<SearchMode, string> = { hybrid: '하이브리드', semantic: '의미', keyword: '키워드' };
export const FIELD_LABEL: Record<SearchField, string> = { title: '제목', description: '설명', checklist: '체크리스트', comment: '댓글' };

/** 의미 / 키워드 / 의미 + 키워드 */
export const sourceLabel = (s: TaskSearchItem['sources']) =>
  s.includes('dense') && s.includes('sparse') ? '의미 + 키워드' : s.includes('dense') ? '의미' : '키워드';

export function Highlighted({ text, ranges }: { text: string; ranges: [number, number][] }) {
  const out: (string | JSX.Element)[] = [];
  let at = 0;
  ranges.forEach(([s, e], i) => {
    if (s > at) out.push(text.slice(at, s));
    out.push(<mark key={i}>{text.slice(s, e)}</mark>);
    at = e;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/** "댓글 · …결제 오류 재현…" */
export function MatchLine({ match }: { match?: TaskSearchMatch }) {
  if (!match) return null;
  return (
    <span className="search-match">
      {FIELD_LABEL[match.field]} · <Highlighted text={match.snippet} ranges={match.highlights} />
    </span>
  );
}

export function ModeChip({ mode, tookMs }: { mode: SearchMode; tookMs: number }) {
  return (
    <span className="search-mode-chip">
      {MODE_LABEL[mode]} · {tookMs}ms
    </span>
  );
}
