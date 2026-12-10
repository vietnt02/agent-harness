# Plan template

Copy headings in order; what each holds is `stages/plan.md` step 3. Hook `rules-budget` notes
a plan write missing a heading or field, or naming a pstack file this session never read.

```
---
status: draft
session: <id>
cwd: <path>
---

# <title>

## Goal
## Hợp đồng đầu ra
Phạm vi dòng: <entity, filter, from when>
## Business impact
## Method
Vấn đề: <the problem in the user's terms, not the ticket's framing; the premise the fix rests on and the read that tested it>
Playbook: `<pstack playbook>` | skip: <reason> (a small task: each `file:dòng` named, no new logic)
Nguyên tắc: `<pstack principle>` → <the choice it decided>; … | không: <reason>
## Actions
## Files and repos
## Done when
## Test strategy
## Prerequisites
## Tried first         (only when a step's success no read can show)
## Manifest            (only when workers or a review step)
## Defaults
## Không làm
## Open questions
```

`Playbook:` and `Nguyên tắc:` name only files read in this session (`method.md` gives each path and
whether the harness uses it); a choice no principle drove names none.
