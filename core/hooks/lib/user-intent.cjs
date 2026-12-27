/**
 * user-intent.cjs - what the user's latest words mean, shared by tier-c-guard and secret-guard
 * so they agree on "is this a question / an approval" and userTexts.
 */
const fs = require('fs');

// What Orca writes into the session is stored like a typed prompt; only its opening tells it apart: a message from another
// agent (`──── From: <ID> (<id>) (worker_done) ────`, or `──── From: an agent on <host> (question) ────`), the note that
// one is waiting, and the note after a restart. Every such opening in the past transcripts of one machine is one of these.
const ORCA_MESSAGE = /^(?:─+ From: \S|You have \d+ orchestration messages?\b|Orca restarted\. Resume the original unfinished user task)/;

// Whether the user's words approve (CLAUDE.md § Scope: a decision is a clear word). Read clause by
// clause: some clause opens with an approval word ("chạy" alone only as the message's first clause,
// so "tôi sửa tay rồi chạy" reports), and no clause stops the work: a stop or drop word ("dừng",
// "huỷ", "khoan", "để sau", "bỏ đi", "chưa cần"), a negation of a work verb within two words ("đừng
// merge", "không cần phải merge"), or a mistake reported with one ("chạy nhầm repo", "merge bị lỗi").
// A negation about something else ("… mà tôi không nắm được") cancels nothing. A bare numbered answer
// ("1 2 3") approves. Read narrow: asking once more costs less than a tier-C step run by mistake.
// A dot or colon ends a clause only before a space or the end, so a link stays whole.
const CLAUSE = /[!,;\n]+|[.:]+(?=\s|$)|\s(?:rồi|nhưng|mà|và|xong|sau đó|then|but|and)\s/iu;
const LEAD = String.raw`^(?:https?:\/\/\S+\s+)?(?:(?:ok|oke|okay|yeah|ừ|thì|giờ thì|cứ|vậy|bạn)\s+)*`;
const OPENS_APPROVAL = new RegExp(`${LEAD}(?:(?:duyệt|chốt|đồng ý|làm hết|làm luôn|làm đi|làm tiếp|xử luôn|xử đi|triển khai|merge|follow deploy|approved?)(?=$|[^\\p{L}])|chạy\\s+(?:đi|luôn|tiếp|plan|autopilot)$)`, 'iu');
// "ok" approves only on its own, or with a particle ("ok nhé", "ok luôn", "ok ok"): it answers the question just asked.
// With another clause it is a filler, so the rest decides ("ok, để tôi xem lại đã" approves nothing,
// "ok, merge đi" approves by "merge"): reading it as a go-ahead would let a tier-C step through.
const OK_ALONE = /^(?:ok|oke|okay)(?:[\s,]+(?:ok|oke|okay|nhé|nha|nhá|ạ|luôn|đi))*[.!,;…~]*$/iu;
// "chạy" with nothing after it approves only as the first clause ("tôi sửa tay rồi chạy" reports).
const ONLY_RUN = new RegExp(`${LEAD}chạy$`, 'iu');
const VERB = '(?:chạy|làm|sửa|fix|triển khai|merge|deploy|push|đẩy|xoá|xóa|giao|tạo|thêm|cài|mở|unpause|backfill|gửi|run|ship|build)';
// A failure reported with the run itself ("merge bị lỗi"); "sửa sai", "gửi lỗi" report nothing.
const RUN_VERB = '(?:chạy|làm|triển khai|merge|deploy|push|đẩy|build|run|ship)';
const STOPS = new RegExp(
  `(?:^|[^\\p{L}])(?<!(?:đừng|không|ko)(?:\\s+có)?\\s+)(?:dừng|tạm dừng|stop|huỷ|hủy|khoan|để sau|bỏ đi|chưa cần|khỏi)(?=$|[^\\p{L}])` +
  `|(?:^|[^\\p{L}])(?:đừng|chưa|không|ko|don['’]t|do not|not)\\s+(?:\\S+\\s+){0,2}${VERB}(?=$|[^\\p{L}])` +
  `|${RUN_VERB}\\s+(?:\\S+\\s+){0,2}(?:nhầm|sai|lỗi|fail|failed|conflict)(?=$|[^\\p{L}])`, 'iu');
// A numbered answer ("1 đồng ý, 2 không", one item a line or a clause) answers the questions by number
// (CLAUDE.md § Scope): it approves only when every item opens with an approval word; one item refused
// or left vague is asked again.
const ITEM = /^\d+\s*[.):]?\s+/;
const REFUSAL = /^(?:không|ko|chưa|no|bỏ|thôi)(?=$|[^\p{L}])/iu;
// Item markers ("1.", "2:", "3)") read as "1 ", so a dot or colon after a number splits no clause.
const unmark = (t) => t.replace(/(^|[\n,;.])\s*(\d+)\s*[.):]\s+/g, '$1 $2 ').trim();
function isApproval(text) {
  const t = unmark(String(text || '').normalize('NFC').trim());
  if (/^[\s\d,]+$/.test(t) && /\d/.test(t)) return true;
  if (OK_ALONE.test(t)) return true;
  const clauses = t.split(CLAUSE).map((c) => c.trim()).filter(Boolean);
  if (clauses.length && clauses.every((c) => ITEM.test(c))) {
    return clauses.every((c) => { const a = c.replace(ITEM, ''); return !STOPS.test(a) && !REFUSAL.test(a) && (OK_ALONE.test(a) || OPENS_APPROVAL.test(a) || ONLY_RUN.test(a)); });
  }
  if (!clauses.length || clauses.some((c) => STOPS.test(c))) return false;
  return ONLY_RUN.test(clauses[0]) || clauses.some((c) => OPENS_APPROVAL.test(c));
}

// Whether the user calls the work off: a clause opens with a word that halts ("khoan", "chờ đã", "dừng lại", "đừng chạy"),
// and no later clause says to go on ("khoan nói chuyện đó, chạy đi"). "dừng DAG cũ" names a thing to stop: an order.
// "đừng" counts only alone or with a verb that runs something: in 911 past messages every other one was about manner ("đừng
// strict quá"). In a long message (a pasted log, a brief) only the opening counts, and a worker's brief is not the user's.
const RUNS = '(?:chạy|làm|bật|tắt|gửi|xoá|xóa|đẩy|triển khai|deploy|merge|push|force|trigger|pause|unpause|backfill|restart|run|send)';
const STOP_LEAD = '^(?:(?:ok|oke|okay|ừ|à|ơ|ấy|này|mà|thôi|cứ|bạn|bạn ơi)\\s+)*';
const END = '(?=$|[^\\p{L}])';
const CALLS_OFF = new RegExp(`${STOP_LEAD}(?:khoan${END}|từ từ(?:\\s+(?:đã|thôi|nhé))?$|(?:chờ|đợi)\\s+(?:(?:tôi|mình)\\s+)?(?:một\\s+)?(?:đã|chút|tí|xíu)${END}|(?:chờ|đợi)\\s+(?:tôi|mình)$` +
  `|(?:tạm\\s+)?(?:dừng|ngừng|stop|huỷ|hủy)(?:$|\\s+(?:lại|hết|ngay|luôn|đã|đi|nhé|nha|nhá|ạ)${END})|để sau${END}` +
  `|đừng(?:$|\\s+(?:có\\s+|vội\\s+)?${RUNS}${END})|(?:không|ko)\\s+${RUNS}\\s+(?:nữa|đâu)${END}` +
  `|(?:don['’]t|do not)\\s+${RUNS}${END}|(?:wait|hold on)$)`, 'iu');
// Only "chạy đi", "làm tiếp": with words in between it may be another thing to do first ("khoan, chạy query kiểm tra trước đi").
const GOES_ON = new RegExp(`${STOP_LEAD}(?:tiếp tục|(?:chạy|làm|bật|triển khai|deploy|run)\\s+(?:đi|luôn|tiếp|nhé))(?:\\s+(?:đi|luôn|nhé|nha))*$`, 'iu');
const LONG = 600;
// Bounded before it is split: a pasted log would make the split slow, and its words are not the user's.
const clausesOf = (text) => text.normalize('NFC').trim().split(CLAUSE).map((c) => c.replace(/[.…~]+$/, '').trim()).filter(Boolean);
function isStop(text) {
  const all = String(text || '');
  if (WORKER_PREAMBLE.test(all) || BRIEF_POINTER.test(all)) return false;
  const clauses = all.length > LONG ? clausesOf(all.slice(0, LONG)).slice(0, 1) : clausesOf(all);
  const at = clauses.findLastIndex((c) => CALLS_OFF.test(c));
  return at >= 0 && !clauses.slice(at + 1).some((c) => GOES_ON.test(c));
}
// Whether a message after a stop lets the work go on: an approval, a plain yes, or an order for what the guard holds. A
// failure told with the verb ("chạy sai rồi") or a wish to see something ("gửi tôi bản nháp") does not.
const ORDERS_RUN = new RegExp(`${LEAD}(?:giờ\\s+)?(?:tiếp tục|chạy|bật|tắt|trigger|pause|unpause|backfill|restart|deploy|triển khai|push|force push|run)${END}`, 'iu');
const YES = /^(?:ừ|ừm|uh|được|yes|yep|go ahead|go)(?:\s+(?:rồi|đó|nhé|nha|đi|em|bạn))*$/iu;
function liftsStop(text) {
  const t = String(text || '').slice(0, LONG);
  if (isStop(t) || isQuestion(t) || STOPS.test(t)) return false;
  return isApproval(t) || clausesOf(t).some((c, k) => ORDERS_RUN.test(c) || (k === 0 && YES.test(c)));
}

// Question words that only ask at the end of a clause ("không cần" is not a question).
const TRAILING = /(?:^|\s)(gì|sao|nào|không|ko|chưa|nhỉ|à|hả|hở)$/;
// A set phrase that ends in one of those words without asking.
const NOT_ASKING = /không sao$/;
// A clause opening with "sao" asks ("thế sao nãy cứ chờ mà không làm luôn").
const LEADING = /^(thế\s+|vậy\s+)?(sao|tại sao|vì sao)\s(?!(chép|lưu|kê)(\s|$))/;
// Phrases that ask wherever they appear.
const ANYWHERE = /(tại sao|vì sao|sao lại|sao không|sao vậy|thế nào|làm sao|bao giờ|bao nhiêu|khi nào|ở đâu|là gì|cái gì)/;
// A request for an answer (a command, a fact, an explanation) waits like a question: "cho tôi câu lệnh".
// Only a clause that opens with it, in a message no other clause of which orders work ("chạy …, xong
// gửi tôi link" is an order).
const REQUEST = /^((cho|gửi|đưa|chỉ)\s+(tôi|mình|anh|em)\s+(xem\s+)?(câu lệnh|lệnh|command|link|danh sách|thông tin|số|bảng|file|đường dẫn|cách)|giải thích|liệt kê|show me|give me|tell me|explain)(?=$|[^\p{L}])/u;
const WORK = /(^|[^\p{L}])(chạy|làm|sửa|fix|triển khai|merge|thêm|tạo|xoá|xóa|deploy|unpause|pause|backfill|cài|đẩy|push|mở|giao|dừng|stop|run|add|create|delete)(?=$|[^\p{L}])/u;
function isRequest(t) {
  const clauses = t.split(/[.!,;:\n]+|\s(?:rồi|và|xong|sau đó|then|and)\s/).map((s) => s.trim()).filter(Boolean);
  const asks = clauses.filter((s) => REQUEST.test(s));
  return asks.length > 0 && !isApproval(t) && !clauses.some((s) => !REQUEST.test(s) && WORK.test(s));
}

// True for a question or a request for an answer (CLAUDE.md § Scope: a question approves nothing). An
// item of a numbered answer that is only a refusal ("2 không") answers, it does not ask.
function isQuestion(text) {
  const t = text.toLowerCase();
  if (t.includes('?') || ANYWHERE.test(t) || isRequest(t)) return true;
  return t
    .replace(/(^|[\n,;.])\s*(\d+)\s*[.):]\s+/g, '$1 $2 ')
    .split(/[.!,;:\n]+/)
    .map((s) => s.trim())
    .filter((s) => !(ITEM.test(s) && REFUSAL.test(s.replace(ITEM, ''))))
    .some((s) => LEADING.test(s) || (TRAILING.test(s) && !NOT_ASKING.test(s)));
}

// A record of a background task or another agent says so in `origin.kind`; a typed one says `human` or nothing, by host.
const fromProgram = (origin) => Boolean(origin && origin.kind && origin.kind !== 'human');
const PROGRAM_TEXT = /^<(task-notification|agent-message|cross-session|command-|local-command|system-reminder)/;

// The text of a message typed while the agent works, or null when the record is not one. An Orca worker's message is
// stored the same way and is told apart by its header.
function midTurnText(rec) {
  const a = rec && rec.type === 'attachment' && !rec.isSidechain && rec.attachment;
  if (!a || a.type !== 'queued_command' || fromProgram(a.origin)) return null;
  const text = (Array.isArray(a.prompt) ? a.prompt.map((b) => b?.text || '').join('\n') : String(a.prompt ?? '')).trim();
  return PROGRAM_TEXT.test(text) || ORCA_MESSAGE.test(text) ? null : text;
}

// The text of a user prompt record, or null when the record is not one: a prompt is stored as a
// string or as an array of `text` / `image` blocks (a hook added context, the user pasted an
// image; the text may then be empty); an array holding a `tool_result` is a tool answer, and the
// summary written after a compact is not the user's words.
// `<system-reminder>` parts are dropped.
function promptText(rec) {
  if (!rec || rec.type !== 'user' || rec.isMeta || rec.isCompactSummary || fromProgram(rec.origin)) return null;
  const c = rec.message?.content;
  let text;
  if (typeof c === 'string') text = c;
  else if (Array.isArray(c) && c.length && c.every((b) => b && (b.type === 'text' || b.type === 'image'))) {
    text = c.filter((b) => b.type === 'text').map((b) => b.text || '').join('\n');
  }
  else return null;
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  // Harness records stored as user strings, not the user's words: a background task's or subagent's
  // result, a `!` shell command and its output, a slash command and its output.
  if (/^<(task-notification|bash-input|bash-stdout|bash-stderr|local-command-stdout|local-command-stderr|command-name|command-message)>/.test(text)) return null;
  if (ORCA_MESSAGE.test(text)) return null;
  return /^This session is being continued from a previous conversation/.test(text) ? null : text;
}

// The texts of the transcript's user prompts (not tool results, meta lines, notifications or Orca
// messages), in order, NFC with LF line ends. `maxBytes` reads only the head of the file.
function userTexts(transcript, maxBytes = Infinity) {
  let raw = '';
  try {
    if (maxBytes === Infinity) raw = fs.readFileSync(transcript, 'utf8');
    else {
      const fd = fs.openSync(transcript, 'r');
      const buf = Buffer.alloc(maxBytes);
      raw = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, maxBytes, 0));
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split('\n')) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d.type !== 'user' || d.isMeta || !d.message || d.isCompactSummary) continue;
    // A task notification or a message from another session carries `origin.kind` other than `human`.
    if (d.origin && typeof d.origin === 'object' && d.origin.kind && d.origin.kind !== 'human') continue;
    const c = d.message.content;
    const text = typeof c === 'string' ? c
      : Array.isArray(c) ? c.filter((x) => x && x.type === 'text').map((x) => x.text || '').join('\n') : '';
    const t = text.trim();
    if (!t || /^<(command-|local-command|system-reminder|task-notification)/.test(t) || ORCA_MESSAGE.test(t)) continue;
    out.push(t.normalize('NFC').replace(/\r\n?/g, '\n'));
  }
  return out;
}

// Whether the user may have written in the chat after `since` (ISO time), a message still queued or typed while the agent
// worked included. Only what is known to come from a program is left out (a background task, another agent, Orca): the
// records of a typed message differ by host and version, so an unknown one counts as the user.
function userSpokeSince(transcript, since) {
  for (const line of fs.readFileSync(transcript, 'utf8').split('\n')) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (!d || d.isMeta || d.isSidechain || d.isCompactSummary || !(String(d.timestamp || '') > since)) continue;
    if (midTurnText(d) !== null) return true;
    let content;
    if (d.type === 'user') content = d.message?.content;
    else if (d.type === 'queue-operation' && d.operation === 'enqueue') content = d.content || '';
    else continue;
    if (fromProgram(d.origin)) continue;
    if (Array.isArray(content) && content.some((b) => b?.type === 'tool_result')) continue;
    const text = (Array.isArray(content) ? content.map((b) => b?.text || '').join('\n') : String(content ?? '')).trim();
    if (!PROGRAM_TEXT.test(text) && !ORCA_MESSAGE.test(text)) return true;
  }
  return false;
}

// True when the session is an Orca dispatched worker: Orca opens a worker's conversation with this
// preamble (`You are working inside Orca, a multi-agent IDE. You are a dispatched worker.`), alone or
// inside a pasted block after a line of its own ("Please carry out this task from my Orca
// coordinator…"), so its first user prompt holds it. Reads only the head of the transcript.
const WORKER_PREAMBLE = /You are working inside Orca, a multi-agent IDE\.\s+You are a dispatched worker\./;
// Orca on a Windows terminal starts a worker with one line instead, naming the command that fetches
// its brief; the CLI is `orca`, `orca-dev` (dev build) or `orca-ide` (WSL). The agy bridge reads it too.
const BRIEF_POINTER = new RegExp('You are a worker started by Orca, the multi-agent IDE you are running in\\. Get your task ' +
  'from Orca by running `?orca(?:-dev|-ide)?\\s+orchestration\\s+brief\\s+--dispatch\\s+ctx_[A-Za-z0-9_-]+');
function dispatchedWorker(transcript) {
  const first = userTexts(transcript, 256 * 1024)[0];
  return Boolean(first && (WORKER_PREAMBLE.test(first) || BRIEF_POINTER.test(first)));
}

module.exports = { isApproval, isQuestion, isStop, liftsStop, promptText, midTurnText, userTexts, userSpokeSince, ORCA_MESSAGE, BRIEF_POINTER, dispatchedWorker };
