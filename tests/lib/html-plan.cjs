'use strict';
// A test plan written as markdown (`---` front matter, `##` headings, item and label lines) turned into the HTML
// plan form every hook reads (core/hooks/lib/plan-file.cjs): the front matter in the comment that opens the file,
// each heading an `h1`/`h2`, every other line its own `p`, so planText gives back the same lines.
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function htmlPlan(md) {
  const m = String(md).match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const front = m ? m[1] : '';
  const body = (m ? m[2] : String(md)).split('\n').map((l) => {
    if (!l.trim()) return '';
    const h = l.match(/^(#{1,2})\s+(.*)$/);
    if (h) return `<h${h[1].length}>${esc(h[2])}</h${h[1].length}>`;
    return `<p>${esc(l)}</p>`;
  }).filter(Boolean).join('\n');
  return `<!--\n---\n${front}\n---\n-->\n<!doctype html>\n<html lang="vi"><body><main>\n${body}\n</main></body></html>\n`;
}
module.exports = { htmlPlan };
