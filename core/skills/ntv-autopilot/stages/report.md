# Report

One report per block, in the fields of `templates/report.md`, in this order:
- `**Đã làm:**` what each action did, what was checked and how, what was not.
- `**Quyết định thay bạn:**` each point Claude decided mid-run (not serious, `stages/plan.md` § Run),
  one line with its reason; a serious point was parked, not decided. Also each finding
  not fixed, with its reason (`stages/review.md`).
- `**Đã park:**` each item, why, and the exact command or decision it needs.
- `**Ngoài phạm vi:**` and `**CHƯA kiểm:**` (`templates/report.md`).

`status: done` only when every `chốt làm` action ran, every `Rủi ro và cách chặn:` line (old layout: `## Done when`) holds `→ đạt:` or
`→ bạn ok:`, and `CHƯA kiểm:` says "không"; a line only the user can check: the report asks them to look
(what, its link) and the plan stays open until their ok.

The report ends in text with the closing questions, numbered, recommendation first
(`communication-style.md` § Format): one for each `Đã park` item, one for each `Ngoài phạm vi:` line
(open an issue in its repo, or leave it), one for each new point. A point the plan's question sweep
should have asked is named as the plan's miss. After the answers, only what they changed. An answer
approving a named action adds it to the plan, approved, and the next run starts with no new gate (the
one exception in `stages/plan.md` § Approve); any other change sends the plan back to `status: draft`.
Mid-run questions: `stages/plan.md` § Run.
