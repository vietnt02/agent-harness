# pstack — cài, cập nhật, và vì sao harness dùng nó như vậy

pstack là lớp phương pháp của harness; `method.md` là bản đồ từng file của nó. File này cho phiên cài hay cập
nhật pstack, trên máy nào cũng vậy. Fact riêng của một máy (cấu hình nào đang bật, thư mục dùng chung) nằm ở
`~/.claude/knowledge/pstack.md` của máy đó, nếu có.

## Quyết định đã chốt, kèm lý do

- **Bản gốc `pstack@cursor-plugins` (marketplace `cursor/plugins`), không bản port, không tự port.** Bản Claude
  Code của bản gốc do tác giả duy trì, sinh tự động từ nguồn (CI đỏ khi lệch), chỉ thêm vào một số file một dòng
  "đọc adapter Claude Code"; tên của Cursor được đối chiếu trong một file riêng của plugin
  (`docs/harness/claude-code.md`), đọc một lần mỗi phiên. Bản port cộng đồng sửa thẳng nội dung, thêm luật riêng
  chưa qua tác giả và bỏ cấm model tự gọi skill. Tự port phải dịch lại theo mỗi bản ra của upstream, và nhiều
  dòng đối chiếu là đổi hành vi, không phải thay chữ. Viet hỏi "Nên cài bản gốc, hay tự port riêng", chốt bản gốc.
- **Không theo model routing của pstack.** Viet: "lauren có unlimited token nên cái model routing của cô ấy chúng
  ta không làm theo được". Ai viết code, model nào: `stages/build.md` § 2 và `adapters/models/`.
- **Không nạp `poteto-mode/SKILL.md`:** Autonomy, subagent viết code và model theo vai của nó trái `CLAUDE.md`.
  Lối vào pstack là hai trường `Playbook:` và `Nguyên tắc:` của plan (`stages/plan.md`); câu nào trỏ vào
  `poteto-mode` thì `method.md` § Overrides trả lời. `autonomous-run` chỉ ở `modes/unattended.md`.
- **Không bao giờ chạy `setup-pstack`**, skill duy nhất model tự gọi được: nó ghi một rule luôn được nạp
  (`~/.claude/rules/pstack-models.md`) chọn model theo vai, đè lên `adapters/models/`.

## Cài trên một máy

1. `claude plugin marketplace add cursor/plugins`, rồi `claude plugin install pstack@cursor-plugins --scope user`
   (trong phiên: `/plugin marketplace add cursor/plugins`, `/plugin install pstack@cursor-plugins`). Chỉ cài
   pstack, không cài plugin khác của marketplace đó.
2. Bật plugin ở mỗi cấu hình Claude Code của máy (mỗi `CLAUDE_CONFIG_DIR`, vd profile của Orca và `~/.claude`);
   `claude plugin list` ở từng cấu hình phải thấy `pstack@cursor-plugins` enabled.
3. `node ~/.claude/scripts/pstack-path.cjs` in được thư mục cài; `node tools/pstack-map.cjs` trong
   `agent-harness` thoát 0. Thoát 1 là bản cài khác commit `method.md` ghim: làm bước 3 của mục Cập nhật.

## Cập nhật

Tự cập nhật để tắt (mặc định của marketplace bên thứ ba): một bản mới có thể thêm playbook hay skill mà
`method.md` chưa có dòng, và agent không biết file đó tồn tại nên tự quyết theo ý mình.

1. Đọc thay đổi của `harness/pstack/` trong `cursor/plugins` từ commit `method.md` ghim.
2. `claude plugin update pstack@cursor-plugins` ở mỗi cấu hình có bật plugin.
3. `node tools/pstack-map.cjs`: mỗi file nó liệt kê được thêm hay bỏ dòng trong `method.md` (trạng thái, ghi đè)
   trong một phiên kaizen, và commit ghim được đổi theo bản mới.
