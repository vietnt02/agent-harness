# Bản dựng lại v2: yêu cầu thật và nơi bộ mới giữ nó

Bộ cũ (tag `v1-final`) có khoảng 430 luật và 22 hook; phần lớn số lần hook chặn nhầm và số commit vá
nằm ở phần phục vụ chính bộ máy (nhãn cho lint đọc, câu chữ ở cổng duyệt, luật về luật). Bản này dựng lại
từ tinh thần chung (nay ở `core/skills/ntv-kaizen/SKILL.md`; "điểm N" dưới đây là điểm của mục đó)
và danh sách yêu cầu thật rút từ audit bộ cũ. Bảng ghi lúc dựng lại (19/12/2026), giữ làm lịch sử: `core/CLAUDE.md` đã rút
gọn sau đó (#224), nên vài chỗ nó trỏ tới không còn. Mỗi dòng dưới đây là một kết quả user cần, và nơi bộ mới giữ
nó; dòng "bỏ" kèm lý do theo tinh thần chung.

Quay lại bộ cũ (không đổi nhánh checkout chính), chạy từ thư mục repo: `git worktree add ../agent-harness-v1 v1-final && sh ../agent-harness-v1/install.sh`.

## Yêu cầu → nơi giữ

| # | Yêu cầu | Nơi giữ |
|---|---|---|
| 1 | Không làm ngoài phạm vi đã chốt; làm trái ý tệ hơn làm sai | `CLAUDE.md` § Điều không được xảy ra |
| 2 | Chốt phạm vi rồi thì chạy đến hết, báo một lần; có một chữ cố định để bắt đầu | `CLAUDE.md` § Lời chốt; `ntv-autopilot` § 2, 3 |
| 3 | Lời user là quan điểm để cân; agent nói đồng ý hay không trước khi làm | `CLAUDE.md` § Lời chốt |
| 4 | Ý user không rõ thì hỏi, không đoán | `CLAUDE.md` § Lời chốt |
| 5 | Agent làm kiến trúc sư: tự quyết kỹ thuật, đưa một đề xuất; chỉ hỏi chuyện kinh doanh | `CLAUDE.md` § Lời chốt; `ntv-architect` |
| 6 | Lỗi đã biết trong hệ thống đang làm được sửa; chỉ hỏi khi nào khi việc sửa đổi phạm vi | `CLAUDE.md` § Lời chốt |
| 7 | Việc không quay lại được hay chạm người khác (cả push thẳng lên nhánh chính, tạo credential) cần user gọi tên; đã gọi tên thì không hỏi lại | `CLAUDE.md` § Điều không được xảy ra; hook `tier-c-guard` |
| 8 | Việc tốn tiền lập một trần, duyệt một lần; gen trả phí một bản | `CLAUDE.md` § Điều không được xảy ra |
| 9 | Không tốn token, model vào thứ user không mở; model Claude chỉ khi user yêu cầu | `CLAUDE.md` § Điều không được xảy ra, § Làm cho đúng; hook `agent-background-guard` |
| 10 | Kết quả giao là đúng: tự soát, bằng chứng đúng tầng, nói thẳng phần chưa kiểm | `CLAUDE.md` § Làm cho đúng; `ntv-autopilot` § 5; `ntv-test` |
| 11 | Không hỏi điều công cụ đọc được | `CLAUDE.md` § Lời chốt |
| 12 | Giờ giấc tính từ đồng hồ; thứ người khác thấy mà sai thì sửa trước khi ra | `CLAUDE.md` § Làm cho đúng, § Điều không được xảy ra |
| 13 | Sự cố nghiêm trọng: dừng mọi việc khác | `CLAUDE.md` § Lời chốt |
| 14 | Output cũ của agent không phải quyết định của user; quyết định cũ mở lại được | `CLAUDE.md` § Lời chốt |
| 15 | Thiết kế theo mục đích, không theo số hôm nay; dữ liệu sai sửa ở nơi ghi | `CLAUDE.md` § Làm cho đúng |
| 16 | Cách nói user dùng được: tiếng Việt, kết quả trước, câu hỏi đánh số, đường dẫn đầy đủ | `CLAUDE.md` § Cách giao tiếp |
| 17 | Đúng tài khoản cho từng repo, dịch vụ | `CLAUDE.md` § Điều không được xảy ra; `rules/mine/identities.md` |
| 18 | Máy sạch: không chạy nền tầng OS, không file rác ở `~`, checkout chính không đổi nhánh | `CLAUDE.md` § Điều không được xảy ra; hook `main-checkout-guard`, `session-servers-guard` |
| 19 | Secret không lọt ra; không bỏ qua hay làm yếu lớp kiểm | `CLAUDE.md` § Điều không được xảy ra; hook `secret-guard` (chặn in giá trị, chấp nhận khe hở) |
| 20 | Kiến thức dùng chung qua các repo; dữ kiện của repo vào repo qua PR | `CLAUDE.md` § Làm cho đúng; `rules/mine/knowledge-index.md` |
| 21 | Việc trong repo có issue, nhánh, PR; nhánh đã merge không push tiếp | `CLAUDE.md` § Làm cho đúng (issue, nhánh, PR); hook `push-after-pr-guard` (nhánh đã merge) |
| 22 | Thủ tục nặng nhẹ theo cỡ việc | `CLAUDE.md` § Lời chốt (ngưỡng file plan) |
| 23 | Trang duyệt ngắn, đọc một lần là quyết được, có hình khi cần | `ntv-autopilot` § 1; `templates/plan.html`; `core/scripts/plan-kit/` |
| 24 | Việc ghi production do coordinator làm, không giao worker | `ntv-autopilot` § 4 |
| 25 | Review độc lập, vừa sức việc | `ntv-autopilot` § 5 |
| 26 | Test đúng chứ không nhiều; kiểm trên bản sao của trạng thái thật | `ntv-test` |
| 27 | Luật nhỏ, không lớn theo từng sự cố; kaizen vẫn ghi mỗi phiên | `ntv-kaizen` § Tinh thần chung, điểm 7–9 (lọc trước khi ghi); hook `session-end` nhắc khi mọi plan của phiên xong |
| 28 | Việc code có phương pháp, agent không làm quá tự do | `CLAUDE.md` § Làm cho đúng (playbook pstack trùng loại việc) |
| 29 | Điều đã chốt sống qua nén context; phiên sau đọc lại được | file plan (`ntv-autopilot` § 1); lời duyệt chỉ có hiệu lực trong phiên đã duyệt |
| 30 | Dữ liệu của một tổ chức không sang hệ thống tổ chức khác | `CLAUDE.md` § Điều không được xảy ra; autoMode của `settings/claude-settings.shared.json` |
| 31 | Chạy tay khi an toàn, không ngồi chờ lịch hay pipeline | `CLAUDE.md` § Làm cho đúng |

## Bỏ, và vì sao

| Thứ bỏ | Vì sao |
|---|---|
| 15 hook (`watch-guard`, `turn-guard`, `rules-budget`, `answer-first`, `merge-test-strategy`, `dispatch-split-guard`, `worker-start-receipt`, `scout-guard`, `missing-tool-guard`, `heavy-reminder`, `push-base-reminder`, `orca-restart-nudge`, `worktree-after-release`, `secret-file-guard`, `lark-chat-secret-guard`) | Phần lớn giữ quy trình hay định dạng của chính harness (điểm 9); hai hook secret gộp thành `secret-guard`; một số lấp chỗ Orca nay đã tự làm (điểm 8) |
| Khung plan cố định và lint nhãn | Máy chỉ cần trạng thái duyệt và bước không quay lại được (điểm 9); trang soạn theo nội dung |
| Lớp ánh xạ pstack (`method.md`) | Playbook của pstack đã đặt tên theo loại việc; lớp ánh xạ phải sửa theo mỗi bản pstack (điểm 8) |
| Kiểm mutation trong `ntv-test` | Công cụ tuỳ chọn, không cổng nào cần (điểm 8) |
| Tool `rules-budget`, `artifact-lint`, `pstack-map`, `kit-parity`, `ledger` | Phục vụ luật về luật và khung cũ (điểm 9) |
| Script `worker-stall`, `watch-worker` | Orca tự báo worker lỗi hay xong (điểm 8, 9) |
| Hook xoá thư mục plan sau 30 ngày | Xoá mất plan cũ, là bản ghi |
| Chép file AgentKit vào repo, chuyển secret sang kho AgentKit | Không chép nội dung có license; secret giữ cách dùng `.env` hiện tại |
