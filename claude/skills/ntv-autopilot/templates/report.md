# Report template

A turn that hands work back carries these labels in this order (`stages/report.md`); one with nothing
to say reads "không". `turn-guard` sends back once a report missing `Ngoài phạm vi:` or `CHƯA kiểm:`.

```
**Claude đã làm:** each action, what was checked and how (link, command, output)
**Quyết định thay bạn:** each reversible technical choice the plan did not state, with its reason
**Đã park:** each item, why, and the exact command or decision it needs
**Ngoài phạm vi:** each known defect in another repo or needing someone else's call (that wins; else, in its repo or system, it is fixed), one line (where, cost); each is put to the user in the block's one ask: open an issue in its repo, or leave it
**CHƯA kiểm:** each claim not checked at its own layer, and why
```
