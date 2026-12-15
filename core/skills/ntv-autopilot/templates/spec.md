# Worker spec template

The spec carries everything in `stages/build.md` § 2 **Spec**, these labelled fields and the lines
below them; `dispatch-split-guard` checks only `Lệnh test của repo:`, `Docs của repo phải đọc:`,
`Mâu thuẫn:` and the inbox line. A field that does not apply says so. Written in Vietnamese with
diacritics (`lessons.md`).

```
Lệnh test của repo: <the command the repo's AGENTS.md/docs/ give for tests the change reaches, with file:line; the whole suite only when the repo names no such command>
Docs của repo phải đọc: <AGENTS.md and the docs/ files the change touches (tests: the repo's test guide)>
Nguyên tắc: <absolute path of each pstack file to read verbatim, from method.md> | không áp dụng
Hợp đồng đầu ra: <from the plan, or "không đổi hợp đồng">
Giả định: <from the second fix round on: the one premise the earlier fixes shared, and the observation that tested it> | không áp dụng
Mâu thuẫn: worker_done says "Mâu thuẫn: không" or lists each place (file:line) where code, data or the repo's conventions (AGENTS.md, docs/) contradict the design; a contradiction found before editing goes through `ask` first

Câu chèn sẵn (giữ nguyên chữ; bỏ câu không áp dụng):
- Trước khi sửa: đọc đúng chỗ thiết kế nêu và docs ở trên; thiết kế dựa vào dữ liệu thì query dữ liệu thật trên toàn bộ dữ liệu. Đọc xong, chỗ code, dữ liệu hay quy chuẩn của repo mâu thuẫn thiết kế thì gửi `ask` (output thô, file:dòng) và chờ trả lời; không mâu thuẫn thì làm đúng thiết kế, không lập kế hoạch lại.
- Chạy `orca orchestration check --peek` trước mỗi commit, trước lệnh dài và sau khoảng mỗi 10 lệnh; có tin mới của coordinator thì làm theo trước, tin đã làm theo thì bỏ qua khi thấy lại. (Bỏ câu này với worker Codex: sandbox chặn Orca CLI, `adapters/orca.md`.)
- Lệnh nặng (build, cả bộ test, typecheck, cài deps) chạy qua `node ~/.claude/scripts/heavy.cjs -- <lệnh>` (lệnh ghép hay có biến môi trường: `-- sh -c '<lệnh>'`; PowerShell: `-- cmd /c "<lệnh>"`), chạy nền vì có thể chờ slot; dev server và lệnh watch không qua slot.
- Test mới phải đỏ trên code chưa sửa; chạy lệnh test của repo một lần; PR ghi lệnh và output thô. Test chặn side effect ra ngoài (thông báo OS, gửi tin, ghi API); lượt kiểm thật chạy trên bản sao state, không trên state live. Fixture không chứa đường dẫn máy, stack trace hay thời điểm chạy.
- Báo cáo nói đã kiểm gì, bằng cách nào, chưa kiểm gì và vì sao. `worker_done` nhiều dòng hay có output thô: ghi ra file ngoài repo rồi gửi bằng `--body-file <file>` (không ghi được file thì `--body-file -` qua stdin), không bằng `--body`; `ask` chỉ nhận `--question` một dòng, chi tiết để trong file và câu hỏi ghi đường dẫn.
- Fetch lỗi thì báo, không đọc tiếp ref cũ trên đĩa.
- Mở trình duyệt: tắt tiếng sau mỗi lần tải trang (`~/.claude/knowledge/browser-debug.md`).
```
