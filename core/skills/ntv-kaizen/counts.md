# Số lần theo kiểu lỗi

Số tích lũy dùng để nhận ra lỗi lặp. Muốn so chất lượng hai bản, dùng cùng bộ ca và mẫu số theo `docs/decision-checks/README.md` trong repo harness.

Mỗi dòng một kiểu lỗi; phiên áp kaizen cộng số từ các file kaizen và từ `~/Desktop/kaizen-sai-so.md`
(`SKILL.md`), qua PR. Không chuyện, không ngày. Kiểu lỗi đã có từ một lần trở lên mà gặp lại thì ghi file kaizen.

| Kiểu lỗi | Số lần |
|---|---|
| Kết luận, đề xuất hay thiết kế khi chưa đọc nguồn hoặc chưa đo ở đúng nơi | 26 |
| Hook nhắc hay báo sai với việc đã làm, đã duyệt | 8 |
| Làm khác hay đổi lại điều user đã chốt | 3 |
| Làm thêm thứ user không nhờ | 3 |
| Tiêu quá mức user đã duyệt, chỉ báo sau | 1 |
| Lệnh hoàn tác làm mất sửa đổi chưa commit của chính việc đó | 1 |
| Làm hay hỏi việc khác khi sự cố nghiêm trọng đang mở | 1 |
| Hỏi có sửa lỗi đã biết không, thay vì khi nào | 1 |
| Giao model nặng cho việc review có phạm vi rõ | 1 |
| Đưa user đường dẫn tương đối, không bấm được | 1 |
| Không nói user cần quay lại lúc nào | 1 |
| Viết plan khi khung còn mở; coi "ok" đệm là lời duyệt | 1 |
| Tên riêng của user trong repo public | 1 |
| Thiết kế dựa vào hành vi công cụ mà knowledge chưa ghi | 1 |
| Nhãn nội bộ của harness hiện ra với user như lời cảnh báo | 2 |
| Nối bước kiểm hay bước sửa với bước chạy thật bằng `;` nên bước trước hỏng mà bước sau vẫn chạy | 3 |
| Quên chạy kaizen cuối phiên ở phiên không có plan | 1 |
| Dùng hết lượt thử có hạn trước khi review xong | 1 |
| Bỏ một bước của quy trình repo mà không nói với user | 1 |
| Đem hiện trạng code ra cãi lại ý tưởng user đang kể, thay vì ghi khoảng cách thành việc cần làm | 1 |
| Không dùng đúng từ user đã dùng, tự đổi sang từ khác | 3 |
| Viết tài liệu tổng quan từ code và tài liệu cũ trước khi hỏi ý tưởng của người chủ dự án | 1 |
| Đọc "đưa tôi X rồi làm" thành đưa xong làm luôn, không hỏi có chờ duyệt X không | 1 |
| Chạy subagent ở foreground làm tin user không vào được | 1 |
| Đưa một con số so sánh mà không nói người dùng thấy khác gì | 1 |
| Hỏi user điều tự suy ra được từ chỗ đặt thay đổi | 1 |
| Đưa câu hỏi chỉ để thử hệ thống ra cho user như câu hỏi thật | 1 |
| Vẽ sơ đồ bằng ký tự trong chat dù đã có ghi chép dùng Mermaid | 1 |
| Không lập plan cho việc nặng, xin quyền từng khúc | 2 |
| Đặt câu trả lời hay lời báo xong trước tool call cuối nên user không thấy | 2 |
| Mở chủ đề khác hay làm bước mới khi câu với user còn mở | 1 |
| Đề xuất một bước do người làm mà không xét họ có làm không | 1 |
| Giao subagent không đặt model nên chạy model mặc định | 1 |
| Dùng subagent cho việc code trong khi luật dặn dùng worker Orca | 1 |
| Script tạm ghi file ra ngoài scratchpad vì dựng sai đường dẫn | 1 |
| Viết phương án mới trong khuôn luật cũ dù số liệu cho thấy luật đó không hiệu quả | 1 |
| Bỏ sót một phần câu hỏi của user | 1 |

## Bộ cũ (trước bản dựng lại, tag `v1-final`)

Đếm theo phần của bộ luật cũ, giữ làm lịch sử; các phần này phần lớn đã bỏ.

| Stage or field | Count |
|---|---|
| `turn-guard` (report fields) | 3 |
| report `Ngoài phạm vi:` (known defect left) | 2 |
| plan `## Method` (`Vấn đề:`, premise, root in another component) | 1 |
| spec `Lệnh test của repo:` | 1 |
| spec `Mâu thuẫn:` (repo docs against the design) | 1 |
| `ntv-kaizen` step 2 (what counts as an incident) | 1 |
| `watch-guard` (Monitor read as a foreground poll) | 1 |
| `artifact-lint` `unreadMethod` (reads through the shell) | 1 |
| build § 3 (a turn a worker wakes; reading a quiet agy worker) | 2 |
| build § 2 (a shell command on a paired host) | 2 |
| `communication-style` (when an ask is sent; several questions read as one yes) | 6 |
| plan § Approve (what approves a plan; an order read as the run approval; an order before the plan read as a decision) | 4 |
| build § 2 Chọn model (Claude unasked, quota before a dispatch; critique model) | 4 |
| `claude/python/setup.sh` (no safe trial run) | 1 |
| `CLAUDE.md` § Scope (what counts as a decision; a plan's gate read as a default) | 3 |
| `CLAUDE.md` § Verification (foresee scope) | 1 |
| plan Test strategy (an unchecked point before merge) | 2 |
| plan Hợp đồng đầu ra (output schema not settled) | 2 |
| build § 2 spec (external data shape, "giả định") | 2 |
| build § 2 Chọn model (builder checklist) | 1 |
| review (threshold, reviewer checkout, a doc PR with or without reviewer) | 3 |
| `ask-format-guard` (ask before the answer) | 1 |
| `worker-start-receipt` (stall command, paired host, watcher left on done, send follow-up, host read from a heredoc, old agy runtime) | 5 |
| machine knowledge file (stale command; Orca automation model flags) | 2 |
| Orca worktree setup script (pip instead of uv) | 1 |
| session end (files left in the repo; no kaizen reminder on Agy; mark lost on reboot; reminder after the kaizen was written) | 4 |
| `adapters/orca.md` (send to a finished worker reopens it; `path:` worktree not yet seen by Orca) | 2 |
| agy bridge (fixtures run inside an agy worker) | 1 |
| build § 1 (who builds a single track) | 1 |
| `tier-c-guard` (a force push passed under a plan that did not name it) | 1 |
| `turn-guard` (language: a link target counted as English prose) | 1 |
| agy bridge (transcript copy dropped tool calls and results) | 3 |
| agy bridge (command output looked up by step index) | 2 |
| `artifact-lint` `fieldValue` (a value on the lines under the label) | 1 |
| `block-once` key (a reminder said again when the command changed) | 4 |
| `main-checkout-guard` (a repo with no remote) | 1 |
| `push-after-pr-guard` (a remote through an SSH alias) | 1 |
| `purpose-and-numbers.md` (today's numbers read as scale only) | 1 |
| `dispatch-split-guard` (a read-only worker the user asked for held for a run question) | 1 |
| `worker-stall` (a fresh dispatch in an old shared worktree read as stale) | 1 |
| `adapters/antigravity.md` spec (agy media budget per session) | 1 |
| `CLAUDE.md` § Verification (a time reason never computed) | 1 |
| `CLAUDE.md` § Verification (paid generations made several at once) | 1 |
| `main-checkout-guard` (a repo in an Orca chat scratch dir) | 1 |
| `rules-budget` `gateAnswered` (bookkeeping on an approved plan spent the answer) | 4 |
| plan `approved:` time (Git Bash prints UTC for a zone name) | 3 |
| `secret-file-guard` (stdout sent to a regular file read as a print) | 1 |
| `CLAUDE.md` § Delegation (another model run with `agy -p`, not an Orca worker) | 1 |
| `CLAUDE.md` overlay order (a project's `AGENTS.md` against the overlay) | 1 |
| classifier `Approved Work` (a hand-off before the PR existed did not approve its merge) | 3 |
| `plan-view-refresh` (a plan path assigned to a shell variable) | 1 |
| `skills-generic` denylist test (new files not yet tracked) | 1 |
