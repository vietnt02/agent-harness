# Report

One report: `**Đã làm:**` with what was checked, and what was not, per action, then `**Quyết định thay
bạn:**`, each technical choice inside a listed action the plan did not state, or a detail the plan named
that the run changed for a reason it found, when it can be undone and changes nothing the user feels
(what users see, the cost, work by hand), one line with its reason (any other such choice was parked),
then `**Đã park:**`, each item with why and the exact command or decision it needs, then
`**Ngoài phạm vi:**` and `**CHƯA kiểm:**` (`templates/report.md`).
`status: done` only when every `chốt làm` action ran, every `## Done when` line holds `→ đạt:` or
`→ bạn ok:`, and `CHƯA kiểm:` says "không"; a line only the user can check: the report asks them to
look (what, its link) and the plan stays open until their ok.

The report ends in text with one question per `Đã park` item, defect left (open an issue in its
repo, or leave it) and new point, recommendation first (`communication-style.md` § Format); a point
the plan's sweep should have asked is named as the plan's miss; after the answers, only what they
changed. An answer approving a named action adds it to the plan, approved, and the next run starts
with no new gate; any other change sends the plan back to `status: draft` and its gate. Never ask
mid-run unless the user writes.
