# Plan template (markdown, the older form)

A new plan is HTML: `templates/plan.html`. This form stays for a plan begun as `.md`, which every hook still
reads. Three parts, in the order the user decides on them; each point is written once, in the part where it is
decided. What each block holds: `stages/plan.md` step 3. Hook `rules-budget` notes a missing part, block,
field or line label; `core/scripts/view.cjs plan` renders the file as the page the user reads (one tab per
part). Plans written before this layout keep their old headings: every hook still reads them.

```
---
status: draft
session: <$CLAUDE_CODE_SESSION_ID>
cwd: <path>
---

# <title>

## 1. Làm gì
Trước và sau:
- <what a person (the user, a teammate, a reader of the data) does or sees> · trước: <today> · sau: <after this block>
Việc sẽ làm:
<lead-in naming the repo, branch, table or host of the steps below; one per group>
1. <what, in the user's words> · tier: A | C — chốt làm | chốt không làm
   <detail lines, indented: files, commands>
Không làm:
- <work not done> (<the user's words>)

## 2. Được mất và cách kiểm
Chi phí: <money, waiting, work by hand>
Từ khi nào: <from when; any interruption or figure off during the switch>
Đường lui: <the way back>
Hợp đồng đầu ra: <what others read that this makes or changes, type and source> | không đổi hợp đồng
Phạm vi dòng: <entity, filter, since, per which decision>   (only when the contract changes)
Rủi ro và cách chặn:
- <risk or claim> · chặn bằng: <what is checked, where> · tầng: <layer> · ai kiểm: Claude (<how>) | bạn (<what, link>) → đạt: <evidence> | → bạn ok: "<words>"
Cần sẵn:
- <need> · kiểm: <check> → <result> · sẵn: có | trước duyệt | sau duyệt, trước bước <N> | không chờ
Kỹ thuật:
- Giả định: <the premise the work rests on and the read that tested it>
- Thiết kế: <files, functions, edge cases, behaviours to guard, to `file:dòng` for a worker> | không: <reason>
- Thư mục: `<absolute path of each repo or worktree it touches>`
- Playbook: `<pstack playbook>` | skip: <reason>
- Nguyên tắc: `<pstack principle>` → <the choice it decided> | không: <reason>
- Manifest: <only when workers or a review step>

## 3. Cần bạn quyết
1. <what it decides> · đề xuất: <option> vì <reason> · chọn: <option> | <option>
   (answered: the line ends ` → bạn: <option>[, <note>]`)
```
