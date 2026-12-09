# Review brief template

The reviewer gets this and nothing of the author's reasoning (`stages/review.md`).

```
PR/MR: <link>, head <sha>, base <sha>; read in a detached worktree at head
Scope: <the manifest line of the reviewer>
Nghiệm thu: <the acceptance items of this round, at most 3–4 for a short-context model>
Lệnh test của repo: <the command that reruns the new tests, red on the unfixed code and green on the fix>
Docs của repo phải đọc: <AGENTS.md and the docs/ the diff must follow (tests: the repo's test guide)>
Mâu thuẫn: the report says "Mâu thuẫn: không" or lists each place (file:line) where the diff contradicts the repo's conventions
Câu hỏi cố định:
(a) Worst run: maximum items × time measured on a real run: within the runtime's time limit?
(b) Which other process (button, schedule, webhook) writes or sends to the same record in the same window?
(c) A diff that fixes a defect: where did the system first go wrong (file:line), is the change there, and which other places share the fault?
Dán nguyên findings kèm output thô và file:dòng; không lọc theo mức độ ở vòng 1.
```
