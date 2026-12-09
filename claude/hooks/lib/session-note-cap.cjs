/**
 * session-note-cap.cjs - the size and shape a session note may take (rules/agent-harness/session-notes.md:
 * only what a compact would make Claude get wrong; detail is re-read from the session jsonl).
 * Capped per section, not in total: a total cap made the sections compete, so a long `Đang làm`
 * squeezed out approvals. `Đang làm` and `Resume` never grow with the session: capped whole.
 * `Đang có hiệu lực` holds the open block's approvals and limits: its lines leave with their block
 * and a decision a plan or issue holds becomes its link, so it is capped whole too, and per line;
 * left uncapped, a session of many blocks reloaded every closed block's lines at each compact.
 * `Đã xong` (one closed topic a line) grows with the work done: capped per line only. Counted in
 * characters: a line cap alone let notes grow by writing longer lines.
 */

// The only `## ` sections a note holds, in this order.
const NOTE_SECTIONS = ['Đang làm', 'Đang có hiệu lực', 'Đã xong', 'Resume'];
const SECTION_CAPS = { 'Đang làm': 300, 'Đang có hiệu lực': 2500, Resume: 300 };
const LINE_CAPS = { 'Đang có hiệu lực': 250, 'Đã xong': 150 };
// What to cut when a cap is passed, per section.
const HOW_TO_CUT = {
  'Đang làm': 'keep one topic and its next step; the story so far is re-read from the session jsonl',
  Resume: 'IDs only',
  'Đang có hiệu lực': 'only the open block and what holds for the whole session: drop the lines of a closed block (its `## Đã xong` line keeps the link), a decision a plan, issue or PR now holds becomes its link, no kaizen notes',
  'Đã xong': 'one closed topic: its result link',
};

// Body text of each `## ` section outside code fences, front matter excluded.
function sections(text) {
  const out = {};
  let fence = false;
  let cur = null;
  const body = String(text || '').normalize('NFC').replace(/^---\n[\s\S]*?\n---/, '');
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && line.match(/^##\s+(.+?)\s*$/);
    if (m) { cur = m[1]; out[cur] = out[cur] || []; continue; }
    if (cur) out[cur].push(line);
  }
  return out;
}

// `## ` headings outside code fences that are not one of NOTE_SECTIONS.
function strayHeadings(text) {
  return Object.keys(sections(text)).filter((s) => !NOTE_SECTIONS.includes(s));
}

// Every cap the note passes: { section, line, n, msg }; `line` marks a per-line cap.
function overCaps(text) {
  const out = [];
  for (const [name, lines] of Object.entries(sections(text))) {
    if (SECTION_CAPS[name]) {
      const n = lines.join('\n').trim().length;
      if (n > SECTION_CAPS[name]) {
        out.push({ section: name, line: false, n, msg: `"## ${name}" is ${n} chars (cap ${SECTION_CAPS[name]}): ${HOW_TO_CUT[name]}` });
      }
    }
    if (LINE_CAPS[name]) {
      for (const line of lines) {
        const n = line.trim().length;
        if (n > LINE_CAPS[name]) {
          out.push({ section: name, line: true, n,
            msg: `a "## ${name}" line is ${n} chars (cap ${LINE_CAPS[name]} a line): "${line.trim().slice(0, 60)}…": ${HOW_TO_CUT[name]}` });
        }
      }
    }
  }
  return out;
}

// The caps an edit newly passes: a section that grew past its cap, or a section holding more
// over-cap lines, or a longer one, than before. Shortening or editing an old over-cap line passes.
function newOverCaps(before, after) {
  const group = (list) => {
    const m = new Map();
    for (const v of list) {
      const k = `${v.section}\n${v.line}`;
      const g = m.get(k) || { count: 0, max: 0 };
      m.set(k, { count: g.count + 1, max: Math.max(g.max, v.n) });
    }
    return m;
  };
  const old = group(overCaps(before));
  const now = overCaps(after);
  const grown = new Set([...group(now)].filter(([k, g]) => {
    const o = old.get(k) || { count: 0, max: 0 };
    return g.count > o.count || g.max > o.max;
  }).map(([k]) => k));
  return now.filter((v) => grown.has(`${v.section}\n${v.line}`));
}

// "## Đang có hiệu lực" lines that record a decision ("Viet chốt", "user đồng ý") with no quoted reply:
// a decision line carries the question asked and the reply (rules/agent-harness/session-notes.md), or an
// opinion reads later as a ruling. A fixed phrase plus a quote mark, never a guess at prose.
const DECISION = /(?<![\p{L}])(?:viet|việt|user|leader|bạn)\s+(?:đã\s+)?(?:chốt|đồng ý|duyệt)(?![\p{L}])/iu;
function bareDecisions(text) {
  return (sections(text)['Đang có hiệu lực'] || []).map((l) => l.trim())
    .filter((l) => DECISION.test(l) && !/["“”]/.test(l));
}

module.exports = { NOTE_SECTIONS, SECTION_CAPS, LINE_CAPS, strayHeadings, overCaps, newOverCaps, bareDecisions };
