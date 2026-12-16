# Plan template

Copy headings in order; what each holds: `stages/plan.md` step 3. Hook `rules-budget` notes a
missing heading or field.

```
---
status: draft
session: <$CLAUDE_CODE_SESSION_ID>
cwd: <path>
---

# <title>

## Goal
## Hợp đồng đầu ra
Phạm vi dòng: <entity, filter, since, per which decision>
## Business impact
## Method
Vấn đề: <the problem in the user's terms, not the ticket's framing; the premise the fix rests on and the read that tested it>
Playbook: `<pstack playbook>` | skip: <reason> (a small task: each `file:dòng` named, no new logic)
Nguyên tắc: `<pstack principle>` → <the choice it decided>; … | không: <reason>
## Actions
## Files and repos
## Done when
- <claim> · tầng: <layer> · ai kiểm: Claude (<how>) | bạn (<what, link>) → đạt: <evidence> | → bạn ok: "<words>"
## Test strategy
## Prerequisites
- <need> · kiểm: <check> → <result> · sẵn: có | trước duyệt | sau duyệt, trước bước <N> | không chờ
## Tried first         (only when a step's success no read can show)
## Manifest            (only when workers or a review step)
## Không làm
## Open questions
```
