/*
 * plan-kit/plan.js: phần hành vi chung của trang plan (ntv-autopilot templates/plan.html). Trang chỉ chứa nội dung;
 * script này thêm:
 * - dưới tiêu đề: trạng thái (đọc từ comment mở đầu file), "bản lúc" (giờ sửa file), dòng duyệt;
 * - thẻ phương án bấm chọn được (`.q .opt`) và ô ghi chú dưới mỗi bước (`[data-step]`) khi plan còn nháp;
 * - ô câu trả lời để chép vào chat: mỗi câu hỏi còn mở một dòng, "bước N: …" cho mỗi ghi chú, "Ý khác: …";
 * - nhớ lựa chọn, ghi chú và vị trí cuộn qua mỗi lần tải lại (hook tải lại tab mỗi khi plan đổi).
 * Không gửi gì đi đâu: user chép câu trả lời vào chat.
 */
(function (root) {
  'use strict';

  const one = (s) => String(s || '').trim().replace(/\s*\n\s*/g, ' / ').replace(/[ \t]+/g, ' ');
  // Chữ để chép: state = { questions: [{ n, value, note }], notes: { <bước>: chữ }, other }.
  function buildAnswer(state) {
    const qs = state.questions || [];
    const notes = Object.keys(state.notes || {}).map((k) => [k, one(state.notes[k])]).filter(([, v]) => v)
      .sort((a, b) => Number(a[0]) - Number(b[0])).map(([k, v]) => `bước ${k}: ${v}`);
    const other = one(state.other);
    const lines = qs.filter((q) => one(q.value) || one(q.note))
      .map((q) => `${q.n}. ${[one(q.value), one(q.note)].filter(Boolean).join(', ')}`);
    const missing = qs.filter((q) => !one(q.value) && !one(q.note)).map((q) => q.n);
    if (!lines.length && !notes.length && !other) return '';
    if (missing.length) lines.push(`(câu ${missing.join(', ')} chưa trả lời)`);
    return [...lines, ...notes, ...(other ? [`Ý khác: ${other}`] : [])].join('\n');
  }

  function frontMatter(text) {
    const m = String(text || '').match(/---\s*\n([\s\S]*?)\n---/);
    const out = {};
    if (m) for (const l of m[1].split('\n')) { const kv = l.match(/^([\w-]+):\s*(.*)$/); if (kv) out[kv[1]] = kv[2].trim(); }
    return out;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { buildAnswer, frontMatter };
  if (typeof document === 'undefined') return;

  const $ = (sel, el) => (el || document).querySelector(sel);
  const $$ = (sel, el) => Array.prototype.slice.call((el || document).querySelectorAll(sel));
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  function start() {
    const comment = Array.prototype.find.call(document.childNodes, (n) => n.nodeType === 8);
    const fm = frontMatter(comment ? comment.nodeValue : '');
    const status = fm.status || 'draft';
    const draft = status === 'draft';
    document.documentElement.classList.add('plan-kit', `st-${status}`);

    const KEY = `plan:${location.pathname}`;
    let st = {};
    try { st = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (_) { st = {}; }
    st.ans = st.ans || {}; st.qnote = st.qnote || {}; st.notes = st.notes || {};
    let restored = false;
    const save = () => { if (restored) st.y = window.scrollY; try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (_) { /* đầy hay bị chặn */ } };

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
    const h1 = $('h1');
    if (h1) h1.after(meta);

    // Bảng: mỗi ô ghi tên cột, cho bố cục thẻ trên điện thoại.
    for (const table of $$('table')) {
      const head = $$('tr:first-child th', table).map((th) => th.textContent.trim());
      for (const tr of $$('tr', table)) $$('td', tr).forEach((td, k) => td.setAttribute('data-label', head[k] || ''));
    }

    // Câu hỏi: câu đã trả lời hiện lựa chọn; câu còn mở bấm chọn được khi plan còn nháp.
    const qs = $$('.q[data-n]').map((q) => {
      const ans = $('.ans', q);
      const answered = ans ? ans.textContent.replace(/^\s*→\s*[^:]*:\s*/, '').trim() : '';
      if (answered) {
        q.classList.add('pk-answered');
        const low = answered.toLowerCase();
        const hit = $$('.opt', q).filter((o) => o.dataset.v && low.startsWith(o.dataset.v.toLowerCase()))
          .sort((a, b) => b.dataset.v.length - a.dataset.v.length)[0];
        for (const o of $$('.opt', q)) o.classList.toggle('on', o === hit);
      }
      return { el: q, n: q.dataset.n, answered };
    });
    const open = qs.filter((q) => !q.answered);
    const steps = $$('[data-step]').map((el) => ({ el, n: el.dataset.step }));
    if (!draft) { requestAnimationFrame(() => { if (st.y) window.scrollTo(0, st.y); restored = true; }); return; }

    for (const q of open) {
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
    function paint() { for (const q of open) for (const o of $$('.opt', q.el)) o.classList.toggle('on', !!st.ans[q.n] && st.ans[q.n] === o.dataset.v); }

    for (const s of steps) {
      const d = make('details', 'pk-note');
      d.appendChild(make('summary', '', 'Ghi chú cho bước này'));
      const ta = make('textarea');
      ta.value = st.notes[s.n] || '';
      if (ta.value.trim()) d.open = true;
      ta.addEventListener('input', () => { st.notes[s.n] = ta.value; render(); save(); });
      d.appendChild(ta);
      s.el.appendChild(d);
    }

    const box = make('div', 'pk-answer');
    box.appendChild(make('div', 'pk-label', 'Câu trả lời để chép vào chat:'));
    const other = make('textarea', 'pk-other');
    other.placeholder = 'Ý khác';
    other.value = st.other || '';
    other.addEventListener('input', () => { st.other = other.value; render(); save(); });
    box.appendChild(other);
    const out = make('pre', 'pk-out');
    box.appendChild(out);
    const btn = make('button', 'pk-copy', 'Chép');
    btn.type = 'button';
    const done = make('span', 'pk-copied');
    btn.addEventListener('click', () => {
      const ok = () => { done.textContent = 'Đã chép'; setTimeout(() => { done.textContent = ''; }, 2000); };
      const select = () => { const r = document.createRange(); r.selectNodeContents(out); const s = getSelection(); s.removeAllRanges(); s.addRange(r); done.textContent = 'Đã chọn, bấm Cmd+C'; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(out.textContent).then(ok, select);
      else select();
    });
    box.append(btn, done);
    const lastQ = qs.length ? qs[qs.length - 1].el : null;
    if (lastQ) lastQ.after(box); else ($('main') || document.body).appendChild(box);

    function render() {
      const state = { questions: open.map((q) => ({ n: q.n, value: st.ans[q.n], note: st.qnote[q.n] })), notes: st.notes, other: st.other };
      out.textContent = buildAnswer(state) || '(chưa có gì để chép)';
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
