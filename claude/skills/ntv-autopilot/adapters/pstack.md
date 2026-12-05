# pstack — cài, cập nhật, và vì sao harness dùng nó như vậy

pstack là lớp phương pháp của harness; `method.md` là bản đồ playbook, nguyên tắc và skill của nó. File này cho
phiên cài hay cập nhật pstack, trên máy nào cũng vậy. Fact riêng của một máy (cấu hình nào dùng chung thư mục
plugin) nằm ở `~/.claude/knowledge/pstack.md` của máy đó, nếu có.

## Quyết định đã chốt, kèm lý do

- **Bản gốc `pstack@cursor-plugins` (marketplace `cursor/plugins`), không bản port, không tự port.** Bản Claude
  Code của bản gốc do tác giả duy trì, sinh tự động từ nguồn (CI đỏ khi lệch): chỉ thêm dòng "đọc adapter Claude
  Code" vào các skill cần, đổi link trỏ ra ngoài cây thành URL; tên của Cursor được đối chiếu trong một file riêng
  của plugin (`docs/harness/claude-code.md`). Bản port cộng đồng sửa thẳng nội dung, thêm luật riêng chưa qua tác
  giả và bỏ cấm model tự gọi skill. Tự port phải dịch lại theo mỗi bản ra của upstream, và nhiều dòng đối chiếu là
  đổi hành vi, không phải thay chữ.
- **Không theo cách chọn model của pstack:** mặc định của nó là model lớn ở effort cao cho việc code, subagent
  viết code, panel nhiều model để review; harness chia việc theo quota của từng dòng model (`stages/build.md` § 2,
  `adapters/models/`).
- **Không nạp `poteto-mode/SKILL.md`:** Autonomy, subagent viết code và model theo vai của nó trái `CLAUDE.md`.
  Lối vào pstack là `Playbook:`, `Nguyên tắc:` của plan và spec (`stages/plan.md`); câu trỏ vào `poteto-mode` thì
  `method.md` § Overrides trả lời. `autonomous-run` chỉ ở `modes/unattended.md`.
- **Không bao giờ chạy `setup-pstack`**, skill duy nhất model tự gọi được: nó ghi một rule luôn được nạp
  (`~/.claude/rules/pstack-models.md`) chọn model theo vai, đè lên `adapters/models/`.

## Cài trên một máy

1. `claude plugin marketplace add cursor/plugins`, rồi `claude plugin install pstack@cursor-plugins --scope user`
   (trong phiên: `/plugin marketplace add cursor/plugins`, `/plugin install pstack@cursor-plugins`). Chỉ cài
   pstack, không cài plugin khác của marketplace đó. Cấu hình Claude Code nào có thư mục `plugins` riêng (mỗi
   `CLAUDE_CONFIG_DIR`, vd profile của Orca) thì cài lại trong cấu hình đó: `plugin enable` không cài.
2. Ở từng cấu hình (đặt `CLAUDE_CONFIG_DIR` của nó; `~/.claude` thì bỏ biến, `env -u CLAUDE_CONFIG_DIR`, không để
   trống: Claude Code đọc biến rỗng là một cấu hình khác): `claude plugin list` thấy
   `pstack@cursor-plugins` enabled, và trong `agent-harness` `node tools/pstack-map.cjs` thoát 0. Thoát 1 thì làm
   theo dòng nó in: file của bản đã cài khác bản `method.md` ghim (dấu `content`), hay tên playbook, skill lệch với
   `method.md` (mục Cập nhật).

## Cập nhật

Tự cập nhật để tắt (mặc định của marketplace bên thứ ba): một bản mới có thể thêm playbook hay skill mà
`method.md` chưa có dòng, và agent không biết file đó tồn tại nên tự quyết theo ý mình. `pstack-map` so mọi file của
plugin (skill, script, adapter Claude Code, agent) với dấu ghim, vì pstack không tăng version mỗi lần đổi; máy khác
kéo `method.md` có dấu mới thì `pstack-map` của máy đó báo lệch: làm các bước dưới.

1. `claude plugin update pstack@cursor-plugins` ở mỗi cấu hình có bật plugin. Lệnh này chỉ lên bản mới nhất, có thể
   mới hơn bản ghim.
2. Đọc thay đổi của `harness/pstack/` trong `cursor/plugins` từ commit ghim tới commit vừa cài (`gitCommitSha` của
   `pstack@cursor-plugins` trong `<cấu hình>/plugins/installed_plugins.json`).
3. Trong một phiên kaizen: thêm hay bỏ dòng `method.md` cho mỗi tên `pstack-map` liệt kê; file đã có dòng mà đổi
   chữ thì xem lại ghi đè của dòng đó; ghim version, commit và dấu `content` của bản vừa cài, kể cả khi không có
   tên nào lệch.
