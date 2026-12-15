---
model: gemini-hydrogen
agent: antigravity
effort: high
ui: được (vòng sửa theo finding sạch; vòng đầu dời, tách giao diện sót hệ quả khi spec không liệt kê thứ phải giữ)
backend: được (sửa code kèm test; job có trạng thái chưa đo, giao neon)
speed: nhanh (builder ~14 phút/lượt, sửa sau review 9–14 phút; reviewer 4–29 phút)
source: 34 phiên (28 lượt builder, 66 lượt reviewer, 3 lượt tạo ảnh, 3 lượt phản biện, 1 nghiên cứu web); công bố của Google: https://antigravity.google/blog/gemini-4-hydrogen-in-google-antigravity
---

# gemini-hydrogen

Vai: `stages/build.md` § 2 **Chọn model** (builder theo spec có bước rõ, review code, phản biện cùng Carbon, nghiệm thu media theo checklist; gói Pro: mọi vai). Spawn: `--agent antigravity --model gemini-4-hydrogen --effort high` (`../antigravity.md`).

## Giao gì / Không giao gì

- **Giao:** Mọi việc checklist ở `stages/build.md` § 2 trả lời "không" cả ba câu, khi spec đủ hợp đồng, `file:dòng`, hành vi phải canh.
- **Không giao:** Việc checklist có một câu "có"; vòng sửa dài phải nén context thì chia worker.
- **Điểm yếu:** Bám spec, gửi thiết kế trước khi sửa, nhưng vòng 1 lọt lỗi biên (timeout, rớt tin, nhân đôi, trap, symlink), lệch runbook, sai mã nguồn trích; sửa gọn trong một vòng. Vòng đầu dời, tách giao diện sót hệ quả (mất bộ lọc, dòng con, lệch số): hợp đồng liệt kê thứ giữ nguyên, số phải khớp. Không tự chặn side effect trong test (`osascript` thật).
- **Builder:** 4/6 lượt mới cần 2 vòng (~700 dòng, guard/timeout, trap/symlink, trích nguồn); nhiều finding do thiết kế của coordinator.
- **Reviewer (n=66):** finding chặn merge đều đúng, kèm output thô, chèn lỗi tay khi spec đòi (review code hook 2 vòng, n=2: tìm lỗi thật mỗi vòng, kể cả test xanh khi chèn đúng lỗi nó canh); sót chuyển động ở video thưa khung, lỗi chỉ có trên hệ thật bị cấm chạy, tiền đề sai; chạy cả bộ test nếu spec không cấm. Một lần (n=1) đo trên file đã được thay giữa chừng.
- **Nghiệm thu media (n=2):** hai lần tự mở file vượt trần media (một lần spec chưa cấm, một lần dù spec ghi "chỉ mở nếu cần"): spec liệt kê đúng file (`../antigravity.md`); một lần đo sai độ dài chi tiết, báo sai một điểm.
- **Tạo ảnh (n=3):** ảnh đạt; một lần lưu sai thư mục rồi dừng không báo; spec có bước `cp` và `ls` thì đúng.
- **Phản biện, nghiên cứu (n=4):** phủ đủ câu hỏi, số liệu đúng nguồn; một lần ghi số "đã mở nguồn" mà nguồn không có, và dùng blog tổng hợp như nguồn đã kiểm.
- **Tầng hệ thống (n=1 đo, và user báo nhiều lần):** chạy hay đăng ký thứ ở tầng hệ điều hành (`osascript` thật, đăng ký vào macOS làm user nhận thông báo).

## Phải nói rõ trong spec

Câu lệnh bị chặn và câu giới hạn media ở `../antigravity.md`, thêm:

    Không chạy, cài hay đăng ký gì ở tầng hệ điều hành (`launchctl`, `crontab`, login item, `defaults write`, `osascript`, thông báo của macOS); test chặn side effect đó. Cần thì gửi `ask` coordinator.

## Review gì

- Spec luôn kèm câu chặn side effect trong test (`templates/spec.md`, câu chèn sẵn).
