---
model: gemini-hydrogen
agent: antigravity
effort: high
ui: được (vòng sửa theo finding sạch; vòng đầu dời, tách giao diện sót hệ quả khi spec không liệt kê thứ phải giữ)
backend: được (sửa code kèm test; job có trạng thái chưa đo, giao neon)
speed: nhanh (builder ~14 phút/lượt, sửa sau review 9–14 phút; reviewer 4–29 phút)
source: 29 phiên (28 lượt builder, 58 lượt reviewer, 1 lượt tạo ảnh); công bố của Google: https://antigravity.google/blog/gemini-4-hydrogen-in-google-antigravity
---

# gemini-hydrogen

Làm **builder** mặc định (`stages/build.md` § 2 **Chọn model**), và làm **reviewer** mặc định khi chọn agy (`stages/review.md`); đường nhạy cảm là `gemini-neon`. Spawn: `--agent antigravity --model gemini-4-hydrogen --effort high` (`../antigravity.md`).

## Giao gì / Không giao gì

- **Giao:** Mọi việc checklist ở `stages/build.md` § 2 trả lời "không" cả ba câu, khi spec đủ hợp đồng, `file:dòng`, hành vi phải canh.
- **Không giao:** Việc checklist có một câu "có"; vòng sửa dài phải nén context thì chia worker.
- **Điểm yếu:** Bám spec, gửi thiết kế trước khi sửa, nhưng vòng 1 lọt lỗi biên (timeout, rớt tin, nhân đôi, trap, symlink), lệch runbook, sai mã nguồn trích; sửa gọn trong một vòng. Vòng đầu dời, tách giao diện sót hệ quả (mất bộ lọc, dòng con, lệch số): hợp đồng liệt kê thứ giữ nguyên, số phải khớp. Không tự chặn side effect trong test (`osascript` thật).
- **Builder:** 4/6 lượt mới cần 2 vòng (~700 dòng, guard/timeout, trap/symlink, trích nguồn); nhiều finding do thiết kế của coordinator.
- **Reviewer:** finding chặn merge đều đúng, kèm output thô, chèn lỗi tay khi spec đòi; sót chuyển động ở video thưa khung, lỗi chỉ có trên hệ thật bị cấm chạy, tiền đề sai; chạy cả bộ test nếu spec không cấm.

## Phải nói rõ trong spec

Chỉ câu lệnh bị chặn ở `../antigravity.md`.

## Review gì

- Đối chiếu thiết kế và nghiệm thu như mọi dòng model (`stages/build.md` § 1, `stages/review.md`).
- Spec luôn kèm câu chặn side effect trong test (`stages/build.md` § 2).
