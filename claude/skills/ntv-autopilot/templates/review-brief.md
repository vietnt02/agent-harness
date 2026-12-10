# Review brief template

The reviewer gets this and nothing of the author's reasoning (`stages/review.md`).

```
PR/MR: <link>, head <sha>, base <sha>; read in a detached worktree at head
Scope: <the manifest line of the reviewer>
Nghiệm thu: <this round's acceptance items, ≤4 for short context>
Lệnh test của repo: <the command that reruns the new tests, red on the unfixed code and green on the fix>
Docs của repo phải đọc: <AGENTS.md, the docs/ the diff follows, the test guide>
Mâu thuẫn: "không", or each file:line where the diff contradicts the repo's conventions
Câu hỏi cố định:
(a) Worst run: maximum items × the time of the builder's real run: within the runtime's limit?
(b) Which other process (button, schedule, webhook) writes or sends to the same record in the same window?
(c) A diff that fixes a defect: where did the system first go wrong (file:line), is the change there, and which other places share the fault?
Không chạy lại bộ test builder đã dán (CI chạy); chỉ chạy lần đỏ của test mới.
Dán nguyên findings kèm output thô và file:dòng; không lọc theo mức độ ở vòng 1.
```
