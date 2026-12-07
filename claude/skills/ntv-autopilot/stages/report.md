# Report

One report: `**Claude đã làm:**` with what was checked, and what was not, per action, then `**Quyết định thay
bạn:**`, each technical choice inside a listed action that the plan did not state, or a technical
detail the plan or an agreed proposal named that the run changed for a reason it found, when the
change can be undone and changes nothing the user feels (what users see, the cost, work by hand), one
line with its reason (a choice needing intent, one that cannot be undone or one that changes what the
user feels was parked, never listed here), then `**Đã park:**`, each item with why and the exact command or decision
it needs, then `**Ngoài phạm vi:**` and `**CHƯA kiểm:**` (`templates/report.md`): each defect left
(one in what the block changes is fixed in it) goes in the ask below as its own question (open an issue in its repo, or leave it).
Every listed action done → `status: done`.

Anything parked or surfaced: in the same turn, the report as text, then one AskUserQuestion
(recommended option first) holding every `Đã park` item and each new point, each question one line,
its detail in the report above it and its options' descriptions; a point the plan's sweep should have
asked is named as the plan's miss; after the answers, only what they changed, never the
report again. An answer approving a named action adds it to the plan, approved, and the next
run starts with no new gate; any other change sends the plan back to `status: draft` and its gate.
Nothing parked or surfaced: no ask, the plan stays `done`. Never ask mid-run unless the user writes.
