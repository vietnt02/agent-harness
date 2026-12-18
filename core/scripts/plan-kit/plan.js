/*
 * plan-kit/plan.js: the behaviour every HTML plan shares (ntv-autopilot templates/plan.html). The plan file holds
 * only its content; this script adds, from that content:
 * - under the title: the status (read from the front matter comment that opens the file), "bản lúc" (the file's
 *   own modified time) and the approval line;
 * - a strip: open questions, tier-C steps, cost;
 * - one tab per `section.part`, by its `h2`;
 * - a note box under each step (`ol.steps > li`) and option cards (`.q .opt`) to click, while the plan is a draft;
 * - the answer to copy into the chat: one line per open question ("(chưa trả lời)" when blank), "bước N: …" per
 *   note, "Ý khác: …"; a run box that makes it the plan's approval too (stages/plan.md § Approve);
 * - memory across a reload (the agent's hook reloads the tab on each plan write): the tab open, the scroll, the
 *   choices and notes, kept in localStorage under the plan's path.
 * Nothing is sent anywhere: the user copies the answer into the chat.
 */
(function (root) {
  'use strict';

  // The text to copy: state = { questions: [{ n, value, note }], notes: { <step number>: text }, other }.
  // It approves nothing (hooks/lib/user-intent.cjs isApproval) unless the run box is ticked and the round is
  // runnable: every open question has an option picked and nothing else is written (no note, no "Ý khác"); then it
  // ends with RUN, the plan's approval with these answers (stages/plan.md § Approve). Otherwise a question round ends
  // with CLOSING, whose "Chưa chạy" stops any approval word in an answer, a note or "Ý khác"; with no open
  // question, the text opens with "Chưa chạy, sửa plan trước:". Each value is one line
  // (a typed line break would start a clause the hooks read alone), and every open question gets a line, a blank
  // one saying so, so a partial answer never reads as a full one.
  const CLOSING = 'Chưa chạy: đây là câu trả lời, chưa phải lời duyệt.';
  const RUN = 'Chạy luôn: ghi các câu trả lời trên vào plan rồi chạy.';
  const clean = (s) => String(s || '').trim();
  // Whether this round may run at once: open questions, each with an option and no note, no step note, no "Ý khác".
  function runnable(state) {
    const qs = state.questions || [];
    return qs.length > 0 && qs.every((q) => clean(q.value) && !clean(q.note))
      && !Object.keys(state.notes || {}).some((k) => clean(state.notes[k])) && !clean(state.other);
  }
  function buildAnswer(state) {
    const one = (s) => String(s || '').trim().replace(/\s*\n\s*/g, ' / ').replace(/[ \t]+/g, ' ');
    const qs = state.questions || [];
    const notes = Object.keys(state.notes || {}).map((k) => [k, one(state.notes[k])]).filter(([, v]) => v)
      .sort((a, b) => Number(a[0]) - Number(b[0])).map(([k, v]) => `bước ${k}: ${v}`);
    const other = one(state.other);
    if (!qs.length) {
      if (!notes.length && !other) return '';
      return ['Chưa chạy, sửa plan trước:', ...notes, ...(other ? [`Ý khác: ${other}`] : [])].join('\n');
    }
    if (!other && !notes.length && !qs.some((q) => one(q.value) || one(q.note))) return '';
    const lines = qs.map((q) => `${q.n}. ${[one(q.value), one(q.note)].filter(Boolean).join(', ') || '(chưa trả lời)'}`);
    lines.push(...notes);
    if (other) lines.push(`Ý khác, chưa chạy: ${other}`);
    lines.push(state.run && runnable(state) ? RUN : CLOSING);
    return lines.join('\n');
  }

  // The front matter fields of the comment that opens the file (`---` … `---`).
  function frontMatter(text) {
    const m = String(text || '').match(/---\s*\n([\s\S]*?)\n---/);
    const out = {};
    if (m) for (const l of m[1].split('\n')) { const kv = l.match(/^([\w-]+):\s*(.*)$/); if (kv) out[kv[1]] = kv[2].trim(); }
    return out;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { buildAnswer, runnable, frontMatter };
  if (typeof document === 'undefined') return;

  const $ = (sel, el) => (el || document).querySelector(sel);
  const $$ = (sel, el) => Array.prototype.slice.call((el || document).querySelectorAll(sel));
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  function start() {
    const comment = Array.prototype.find.call(document.childNodes, (n) => n.nodeType === 8);
    const fm = frontMatter(comment ? comment.nodeValue : '');
    const status = fm.status || 'draft';
    const locked = status !== 'draft';
    document.documentElement.classList.add('plan-kit', `st-${status}`);

    const KEY = `plan:${location.pathname}`;
    let st = {};
    try { st = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (_) { st = {}; }
    st.ans = st.ans || {}; st.qnote = st.qnote || {}; st.notes = st.notes || {};
    // The scroll is saved only once the saved one is restored: saving earlier would write the fresh page's 0 over it.
    let restored = false;
    const save = () => { if (restored) st.y = window.scrollY; try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (_) { /* full or blocked */ } };

    // Under the title: status, the version's time, the approval.
    const h1 = $('h1');
    const meta = make('div', 'pk-meta');
    meta.appendChild(make('span', `pk-badge pk-st-${status}`, status));
    const t = new Date(document.lastModified);
    if (!isNaN(t)) {
      const p = (n) => String(n).padStart(2, '0');
      const v = make('span', 'pk-ver');
      v.append('bản lúc ', make('b', '', `${p(t.getHours())}:${p(t.getMinutes())}`), ` ${p(t.getDate())}/${p(t.getMonth() + 1)}`);
      meta.appendChild(v);
    }
    if (fm.approved) meta.appendChild(make('span', 'pk-appr', `Duyệt: ${fm.approved}`));
    if (fm.approved_followup) meta.appendChild(make('span', 'pk-appr', `Duyệt thêm: ${fm.approved_followup}`));
    if (h1) h1.after(meta);

    // Steps: their numbers, tier C, a note box each.
    const steps = [];
    for (const ol of $$('ol.steps')) {
      const first = Number(ol.getAttribute('start') || 1);
      $$(':scope > li', ol).forEach((li, k) => {
        const n = String(Number(li.getAttribute('value')) || first + k);
        li.dataset.n = n;
        const text = li.textContent.replace(/\s+/g, ' ');
        const c = /tier:\s*C\b/.test(text) && !/chốt không làm/.test(text);
        if (c) li.classList.add('pk-c');
        if (/chốt không làm/.test(text)) li.classList.add('pk-no');
        const title = text.split(' · ')[0].trim();
        // A note is kept under its step's title, so a renumbered plan never copies it under another step.
        steps.push({ n, li, c, title, key: title.slice(0, 120) });
      });
    }

    // Questions: open ones take clicks; answered ones show the answer, locked.
    const qs = $$('.q[data-n]').map((q) => {
      const ans = $('.ans', q);
      const answered = ans ? ans.textContent.replace(/^\s*→\s*bạn:\s*/, '').trim() : '';
      if (answered) {
        q.classList.add('pk-answered');
        // The answer names one option: the longest `data-v` it opens with, so `gom` never also marks `gom hai PR`.
        const low = answered.toLowerCase();
        const hit = $$('.opt', q).filter((o) => o.dataset.v && low.startsWith(o.dataset.v.toLowerCase()))
          .sort((a, b) => b.dataset.v.length - a.dataset.v.length)[0];
        for (const o of $$('.opt', q)) o.classList.toggle('on', o === hit);
      }
      return { el: q, n: q.dataset.n, answered };
    });
    const open = qs.filter((q) => !q.answered);

    // The strip under the title.
    const strip = make('div', 'pk-strip');
    const cell = (label, body, cls) => { const d = make('div', cls || ''); d.appendChild(make('b', '', label)); d.appendChild(body); strip.appendChild(d); };
    cell('Cần bạn quyết', make('span', '', open.length ? `${open.length} câu (phần 3)` : (qs.length ? `không còn câu nào, ${qs.length} câu đã trả lời` : 'không có câu nào')));
    const cs = steps.filter((s) => s.c);
    if (cs.length) {
      const ul = make('ul');
      for (const s of cs) ul.appendChild(make('li', '', `${s.n}. ${s.title}`));
      cell(`Bước tier C (${cs.length})`, ul, 'pk-strip-c');
    } else cell('Bước tier C', make('span', '', 'không có'));
    const cost = $$('p').find((p) => /^\s*Chi phí:/.test(p.textContent));
    if (cost) cell('Chi phí', make('span', '', cost.textContent.replace(/^\s*Chi phí:\s*/, '')));
    meta.after(strip);

    // Tables: each cell names its column, for the card layout on a phone.
    for (const table of $$('table')) {
      const head = $$('tr:first-child th', table).map((th) => th.textContent.trim());
      for (const tr of $$('tr', table)) $$('td', tr).forEach((td, k) => td.setAttribute('data-label', head[k] || ''));
    }

    // Notes under each step, while the plan is a draft.
    if (!locked) {
      for (const s of steps) {
        const d = make('details', 'pk-note');
        d.appendChild(make('summary', '', 'Ghi chú cho bước này'));
        const ta = make('textarea');
        ta.value = st.notes[s.key] || '';
        if (ta.value.trim()) { d.open = true; s.li.classList.add('pk-noted'); }
        ta.addEventListener('input', () => { st.notes[s.key] = ta.value; s.li.classList.toggle('pk-noted', !!ta.value.trim()); render(); save(); });
        d.appendChild(ta);
        s.li.appendChild(d);
      }
    }

    // Option cards and a note per open question.
    for (const q of open) {
      if (locked) break;
      for (const o of $$('.opt', q.el)) {
        o.setAttribute('role', 'button');
        o.tabIndex = 0;
        const pick = () => { st.ans[q.n] = st.ans[q.n] === o.dataset.v ? '' : o.dataset.v; paint(); render(); save(); };
        o.addEventListener('click', pick);
        o.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
      }
      const ta = make('textarea', 'pk-qnote');
      ta.placeholder = 'Ghi chú cho câu này (tuỳ chọn)';
      ta.value = st.qnote[q.n] || '';
      ta.addEventListener('input', () => { st.qnote[q.n] = ta.value; render(); save(); });
      q.el.appendChild(ta);
    }
    function paint() {
      for (const q of open) for (const o of $$('.opt', q.el)) o.classList.toggle('on', !!st.ans[q.n] && st.ans[q.n] === o.dataset.v);
    }

    // The answer box, at the end of part 3 (or of the page), while the plan is a draft.
    let out = null;
    let runBox = null;
    let runHint = null;
    if (!locked) {
      const box = make('div', 'pk-answer');
      box.appendChild(make('div', 'pk-label', open.length ? 'Câu trả lời để chép vào chat:' : 'Không còn câu hỏi. Ghi chú để chép vào chat:'));
      const other = make('textarea', 'pk-other');
      other.placeholder = 'Ý khác';
      other.value = st.other || '';
      other.addEventListener('input', () => { st.other = other.value; render(); save(); });
      box.appendChild(other);
      if (open.length) {
        const lab = make('label', 'pk-run');
        runBox = make('input');
        runBox.type = 'checkbox';
        runBox.checked = !!st.run;
        runBox.addEventListener('change', () => { st.run = runBox.checked; render(); save(); });
        lab.append(runBox, ' Trả lời xong thì chạy luôn');
        runHint = make('span', 'pk-run-hint');
        lab.appendChild(runHint);
        box.appendChild(lab);
      }
      out = make('pre', 'pk-out');
      box.appendChild(out);
      const btn = make('button', 'pk-copy', 'Chép');
      btn.type = 'button';
      const done = make('span', 'pk-copied');
      btn.addEventListener('click', () => {
        const text = out.textContent;
        const ok = () => { done.textContent = 'Đã chép'; setTimeout(() => { done.textContent = ''; }, 2000); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, () => select());
        else select();
        function select() { const r = document.createRange(); r.selectNodeContents(out); const s = getSelection(); s.removeAllRanges(); s.addRange(r); done.textContent = 'Đã chọn, bấm Cmd+C'; }
      });
      box.appendChild(btn);
      box.appendChild(done);
      const parts = $$('section.part');
      const ask = parts.find((p) => /^\s*3\./.test(($('h2', p) || {}).textContent || '')) || parts[parts.length - 1] || $('main') || document.body;
      ask.appendChild(box);
    }
    function render() {
      if (!out) return;
      const notes = {};
      for (const s of steps) if (st.notes[s.key]) notes[s.n] = st.notes[s.key];
      const state = { questions: open.map((q) => ({ n: q.n, value: st.ans[q.n], note: st.qnote[q.n] })), notes, other: st.other, run: !!st.run };
      if (runBox) {
        const ok = runnable(state);
        runBox.disabled = !ok;
        // Shown ticked only while it takes effect; the wish is kept and shows again once the round is all cards.
        runBox.checked = ok && !!st.run;
        runBox.parentNode.classList.toggle('pk-run-off', !ok);
        runHint.textContent = ok ? '' : ' (chỉ khi mọi câu đã chọn một thẻ, không có ghi chú hay Ý khác)';
      }
      out.textContent = buildAnswer(state) || '(chưa có gì để chép)';
    }

    // Tabs, one per part.
    const parts = $$('section.part');
    if (parts.length) {
      const nav = make('nav', 'pk-tabs');
      parts.forEach((p, i) => {
        p.dataset.i = String(i);
        const b = make('button', '', (($('h2', p) || {}).textContent || `Phần ${i + 1}`).trim());
        b.type = 'button';
        b.dataset.i = String(i);
        nav.appendChild(b);
      });
      strip.after(nav);
      const show = (i, top) => {
        st.p = i;
        for (const p of parts) p.classList.toggle('on', Number(p.dataset.i) === i);
        for (const b of $$('button', nav)) b.classList.toggle('on', Number(b.dataset.i) === i);
        if (top) { const y = nav.getBoundingClientRect().top + window.scrollY - 4; if (window.scrollY > y) window.scrollTo(0, y); }
        save();
      };
      nav.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) show(Number(b.dataset.i), true); });
      const want = Number(st.p);
      show(want >= 0 && want < parts.length ? want : 0, false);
    }

    paint();
    render();
    let timer = null;
    window.addEventListener('scroll', () => { clearTimeout(timer); timer = setTimeout(save, 150); }, { passive: true });
    requestAnimationFrame(() => { if (st.y) window.scrollTo(0, st.y); restored = true; });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}(this));
