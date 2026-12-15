# Report template

A turn that hands work back carries these labels in this order (`stages/report.md`); one with nothing
to say reads "không". `turn-guard` checks the last two on the turn that closes a plan.

```
**Đã làm:** each action, what was checked and how (link, command, output)
**Quyết định thay bạn:** each choice Claude made alone under `stages/plan.md` step 3, Defaults, with its reason; each merge unreviewed; each finding not fixed, with its reason
**Đã park:** each item, why, and the exact command or decision it needs
**Ngoài phạm vi:** each known defect in another repo, or needing someone else's call, one line (where, cost), each a closing question (an issue there, or leave it); a defect in the repo or system the block changes is fixed in the block, never listed here
**CHƯA kiểm:** each claim not checked at its own layer, and why
```
