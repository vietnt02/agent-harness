# Worker spec template

The spec carries everything in `stages/build.md` § 2 **Spec** and these labelled fields;
`dispatch-split-guard` notes back a spec missing `Lệnh test của repo:`, `Docs của repo phải đọc:` or
`Mâu thuẫn:`. A field that does not apply says so.

```
Lệnh test của repo: <the command the repo's AGENTS.md/docs/ give for tests the change reaches, with file:line; the whole suite only when the repo names no such command>
Docs của repo phải đọc: <AGENTS.md and the docs/ files the change touches (tests: the repo's test guide)>
Nguyên tắc: <absolute path of each pstack file to read verbatim, from method.md> | không áp dụng
Hợp đồng đầu ra: <from the plan, or "không đổi hợp đồng">
Giả định: <from the second fix round on: the one premise the earlier fixes shared, and the observation that tested it> | không áp dụng
Mâu thuẫn: worker_done says "Mâu thuẫn: không" or lists each place (file:line) where code, data or the repo's conventions (AGENTS.md, docs/) contradict the design; a contradiction found before editing goes through `ask` first
```
