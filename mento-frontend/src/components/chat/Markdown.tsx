import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * Agent reply text. GFM (tables, strikethrough, task lists); raw HTML is not rendered (no rehype-raw),
 * so `<script>` / `<img onerror>` in a reply stay plain text. react-markdown's default URL sanitizer applies.
 */
const components: Components = {
  a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  // wide tables scroll inside the bubble instead of stretching it
  table: ({ node: _n, ...props }) => (
    <div className="md-table">
      <table {...props} />
    </div>
  ),
};

/**
 * While text streams in, hide what would render as raw markup for a moment:
 * the unfinished last line, a table whose header/separator rows aren't both in yet,
 * and unclosed ** / ` / ``` (closed temporarily).
 */
export function stabilize(text: string): string {
  let t = text;
  const nl = t.lastIndexOf('\n');
  if (nl !== -1) t = t.slice(0, nl);
  const lines = t.split('\n');
  let start = lines.length;
  while (start > 0 && /^\s*\|/.test(lines[start - 1])) start--;
  const tableLines = lines.length - start;
  if (tableLines > 0 && !(tableLines >= 2 && /^\s*\|?\s*:?-{2,}/.test(lines[start + 1] ?? ''))) t = lines.slice(0, start).join('\n');
  if ((t.match(/```/g) ?? []).length % 2) t += '\n```';
  const noFences = t.replace(/```[\s\S]*?```/g, '');
  if ((noFences.match(/\*\*/g) ?? []).length % 2) t += '**';
  if ((noFences.replace(/\*\*/g, '').match(/`/g) ?? []).length % 2) t += '`';
  return t;
}

export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {streaming ? stabilize(text) : text}
      </ReactMarkdown>
    </div>
  );
});
