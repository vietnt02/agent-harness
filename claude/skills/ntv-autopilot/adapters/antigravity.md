# Antigravity (`agy`) — Chọn model, spawn worker và gỡ lỗi

`agy` chạy chế độ **CLI** (terminal) trong Orca, cả Coordinator lẫn `worker-start --agent antigravity`. Cấu hình máy, runtime, symlink và hook bridge: `~/.claude/knowledge/orca.md` § Antigravity.

## Điều Coordinator phải biết về runtime

- **Giới hạn lệnh:** lệnh foreground tự cắt ở 600 giây; bước dài hơn phải chạy nền và ghi log.
- **Chạy nền `watch.sh` và `schedule`:** `run_command` không có `run_in_background`; vòng `watch.sh` chạy nền bằng `WaitMsBeforeAsync: 500` (có thể kèm `NotificationTimeoutSeconds`, không đặt `IsDaemon` vì lệnh tự thoát; `--once` chạy foreground). Dùng `watch.sh` khi chờ trạng thái hệ ngoài (CI, DAG, worker-stall) để khỏi tốn lượt model; dùng `schedule` native cho hẹn giờ một lần hoặc nhắc lặp.
- **Kênh điều phối:** dùng `orca orchestration` (`stages/build.md` § 3).
- **Context thực tế nhỏ hơn API gốc:** Argon/Carbon 1M, Hydrogen (API 1M) và Neon chưa đo. Gần đầy `agy` tự nén không báo lỗi — chia task nhỏ (`stages/build.md` § 2).

## Chọn model và Spawn Worker

- **Phân vai (`stages/build.md` § 2, `stages/review.md`):**
  - Builder: `gemini-4-neon` hoặc `gemini-4-hydrogen` (`--effort high`, `stages/build.md` § 2); Reviewer: mặc định `gemini-4-hydrogen`, đường nhạy cảm `gemini-4-neon` (`stages/review.md`); `gemini-4-carbon`/`gemini-4-argon` chỉ khi user chỉ định. Mọi model Gemini chung quota (`MSYS_NO_PATHCONV=1 agy -p "/usage"`).
  - Coordinator (user mở trực tiếp): `gemini-4-argon` (`--effort high`). Không dùng model Claude qua `agy`; luôn ghi tên agent (`agy gemini-4-hydrogen high`) trong manifest, spec, báo cáo.
- **Truyền đủ `--model` và `--effort`** (`worker-start --agent antigravity --model <slug trần> --effort <mức>`): thiếu `--model` sẽ lấy model của Coordinator.
- **Tra slug và effort:** chạy `agy models` (`<slug>\t<tên>`), bỏ đuôi `-low|-medium|-high|-xhigh` làm **slug trần** cho `--model`; đuôi của model là `--effort` hợp lệ (`gemini-4-argon`, `gemini-4-carbon`: `low`/`medium`/`high`; `gemini-4-hydrogen`, `gemini-4-neon`: thêm `xhigh`; `gpt-oss-120b`: `medium`). Không truyền slug kèm đuôi. Sau spawn, so `launch.effective` với `launch.requested` (`stages/build.md` § 2).

## Quyền thực thi và Policy Guardian

- Quyền worker theo Orca (Settings → Agents → Permissions, ghi ở `~/.claude/knowledge/orca.md`; user chọn, không đổi). Full access (`--dangerously-skip-permissions`): không cổng hỏi, nên spec (worktree, file được sửa) và hook bridge giữ ranh giới. "Approve for me" (`--mode auto`): tài khoản không có Auto thì in `--mode auto is not available for this account` rồi chạy theo `toolPermission` trong `settings.json`. Không dùng `proceed-in-sandbox` (chặn mạng).
- **Policy Guardian:** LLM chấm từng lệnh, chặn gửi dữ liệu ra ngoài, cài package lạ, đọc `.env`/SSH key dù user đã duyệt.
- **Phải nói rõ trong spec — câu chèn sẵn vào `--spec` cho mọi worker `agy`:**

      Lệnh bị chặn (do permission hoặc Policy Guardian) thì giữ nguyên thay đổi và báo coordinator qua ask, kèm lệnh và lý do bị chặn; không tìm cách lách.

## Chẩn đoán sự cố (Triệu chứng → Làm gì)

| Triệu chứng | Làm gì |
|---|---|
| `requires --effort (available: ...)` | Slug trần thiếu `--effort`; truyền thêm `--effort <mức>` hợp lệ theo `agy models`. |
| `conflicts with --effort=<mức>` hoặc `not recognized as a known model` | Đã truyền slug kèm đuôi effort hoặc chuỗi lạ vào `--model`; đổi sang slug trần kèm `--effort`. |
| `has no "<mức>" effort` | Model không có mức đó (`max` không có trên `agy`; `xhigh` chỉ có ở `gemini-4-hydrogen` và `gemini-4-neon`); tra lại đuôi trong `agy models`. |
| `plan model not specified`, `outcome_unknown` hoặc `turn_start_unobserved` | Spec vào trước khi `agy` đăng nhập xong hoặc sai cờ model. Luôn gọi `worker-start --full`: bản concise trả 0 cả khi lượt đầu chưa được quan sát, `--full` trả 1 cho mọi trạng thái khác `ready`. Kiểm cờ; nếu đúng thì `worker-abandon --dispatch <id>` rồi `worker-start --task <task> --retry-of <id> --full` kèm lại `--worktree`, `--agent`, `--model`, `--effort` và `--keep-open` (retry không thừa hưởng placement hay keep-open; `adapters/orca.md` § Khi có sự cố). |
| `lastError: The native Antigravity account changed…` | Lệch tài khoản giữa vault Orca và `agy`. Khởi động qua shell trống: `orca terminal create --worktree path:<wt> --title <w> --json` → `orca terminal send --terminal <h> --text "agy --model <slug> --effort <mức>" --enter` → `orca terminal read --terminal <h>` (hỏi trust thư mục thì gửi `--enter`; chờ dòng email + gói) → `orca orchestration worker-start --spec … --terminal <h> --worktree path:<wt>`. Xong việc (worker đã `worker_done`, đã kiểm xong) tự `orca terminal close`: release, tay hay tự động, không đóng terminal tạo tay. |
| `agent_prompt_blocked`, `agent_not_ready`, `blocked-prompt` (`worker-stall`) | `agy` dừng ở thẻ chờ phím: model mới ("Introducing …") hay khảo sát ("How's the CLI experience"). `orca terminal read --terminal <h>` thấy thẻ; `orca terminal send --terminal <h>` (không `--enter`) `--text $'\x1b'` cho thẻ model, `--text 0` cho thẻ khảo sát, rồi gửi lại tin (dispatch failed: `worker-start --task <task> --retry-of <id> --terminal <h> --full`, thêm `--keep-open` nếu đang giữ mở). Worker không có terminal (kiểu Chat): giao lại bằng `worker-start --spec-file <spec> --worktree path:<worktree cũ>`, không `--repo`, không `--task`/`--retry-of` cùng `--spec-file`. |
| Worker đứng chờ duyệt hoặc bị Policy Guardian chặn | Kiểm quyền Antigravity trong Orca và `toolPermission` với `~/.claude/knowledge/orca.md`; worker đứng ở câu hỏi của rule (thao tác không đảo ngược được) thì trả lời nó trong Orca hoặc sửa spec; vướng Policy Guardian thì sửa phạm vi spec. |
