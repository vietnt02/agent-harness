# Review brief template

The reviewer gets this and nothing of the author's reasoning (`stages/review.md`).

```
PR/MR: <link>, head <sha>, base <sha>; read in a detached worktree at head
Scope: <the manifest line of the reviewer>
Nghiệm thu: <this round's acceptance items, ≤4 for short context>
Lệnh test của repo: <reruns the new tests: red on unfixed code, green on the fix>
Docs của repo phải đọc: <AGENTS.md, the docs/ the diff follows, the test guide>
Mâu thuẫn: "không", or each file:line contradicting the repo's conventions
Câu hỏi cố định:
(a) Worst run: max item count (coordinator × builder's run time, at the gate)?
(b) Which other process (button, schedule, webhook) writes or sends to the same record in the same window?
(c) A fix: where did the system first go wrong (file:line), is the change there, where else is the fault?
Mỗi test mới hay sửa một dòng: canh gì · trùng test nào (file:dòng) · lỗi chèn vào code trên bản sao → đỏ/xanh · lần đỏ (test mới)
Không chạy bộ test của repo (CI chạy).
Dán nguyên findings kèm output thô và file:dòng; không lọc theo mức độ ở vòng 1.
```
