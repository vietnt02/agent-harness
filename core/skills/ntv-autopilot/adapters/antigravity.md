# Agy (Antigravity) — spawn worker và gỡ lỗi

`agy` chạy **Chat** trong Orca, cả Coordinator lẫn worker. Runtime, đường dẫn, tham số công cụ, chuỗi lỗi
và cách gỡ từng lỗi: `~/.claude/knowledge/orca.md` § Antigravity. Model nào làm vai nào: `stages/build.md`
§ 2 **Chọn model**.

## Luật

- **Bước dài chạy nền và ghi log**: lệnh foreground của agy bị cắt (trần: knowledge). Chờ hệ ngoài (CI,
  DAG, worker-stall) qua `watch.sh` chạy nền; hẹn giờ, nhắc lặp qua `schedule` native.
- **Điều phối** qua `orca orchestration` (`stages/build.md` § 3); worker chat không nhận `orca terminal send`.
- **Context gần đầy thì agy tự nén không báo**: chia task nhỏ (`stages/build.md` § 2).
- **Truyền đủ `--model` (slug trần) và `--effort`** (`worker-start --agent antigravity --model <slug> --effort <mức>`):
  thiếu `--model` thì worker lấy model của Coordinator. Slug và mức hợp lệ: `agy models` (bỏ đuôi
  `-low|-medium|-high|-xhigh`). Chat: sau spawn so `launch.effective` với `launch.requested`. Ghi tên agent
  (`agy gemini-4-hydrogen high`) ở manifest, spec, báo cáo; không dùng Claude qua `agy`. Coordinator khi
  user mở `agy` trực tiếp: model trong settings agy (knowledge).
- **Quyền**: worker chat theo `toolPermission`, `artifactReviewPolicy` của `settings.json` và Orca Settings
  → Chat → Permissions; worker terminal theo Orca Settings → Agents → Permissions (user chọn, không đổi).
  Không cổng hỏi thì spec (worktree, file được sửa) và hook bridge giữ ranh giới. Không dùng
  `proceed-in-sandbox` (chặn mạng). Policy Guardian (một LLM chấm từng lệnh) chặn gửi dữ liệu ra ngoài,
  cài package lạ, đọc `.env` hay SSH key dù user đã duyệt: vướng thì sửa phạm vi spec.
- **Lỗi khi giao**: đọc `failedStage`, `next` của receipt, gọi `worker-start --full`; không chạy lại y
  nguyên (`adapters/orca.md` § Khi có sự cố). Từng chuỗi lỗi và cách gỡ: knowledge.

## Phải nói rõ trong spec — câu chèn sẵn vào `--spec` cho mọi worker `agy`

    Lệnh bị chặn (do permission hoặc Policy Guardian) thì giữ nguyên thay đổi và báo coordinator qua ask, kèm lệnh và lý do bị chặn; không tìm cách lách.

Worker phải xem ảnh, video hay âm thanh: agy gửi mọi file nó mở vào model và cộng dồn cả phiên dưới một
trần (knowledge), vượt trần là worker chết. Spec liệt kê đúng từng file được mở, tổng dưới trần, kèm câu:

    Chỉ mở đúng các file media spec liệt kê; không mở file media nào khác, kể cả bản gốc độ phân giải cao. Cần đo kỹ thuật (độ dài, khung, âm lượng) thì dùng ffmpeg/ffprobe trong shell.
