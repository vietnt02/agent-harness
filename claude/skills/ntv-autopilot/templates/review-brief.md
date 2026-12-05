# Review brief template

The reviewer gets this and nothing of the author's reasoning (`stages/review.md`).

```
PR/MR: <link>, head <sha>, base <sha>
Scope: <the manifest line of the reviewer>
Nghiệm thu: <the acceptance items of this round, at most 3–4 for a short-context model>
Câu hỏi cố định:
(a) Worst run: maximum items × time measured on a real run: within the runtime's time limit?
(b) Which other process (button, schedule, webhook) writes or sends to the same record in the same window?
(c) A diff that fixes a defect: where did the system first go wrong (file:line), is the change there, and which other places share the fault?
Dán nguyên findings kèm output thô và file:dòng; không lọc theo mức độ ở vòng 1.
```
