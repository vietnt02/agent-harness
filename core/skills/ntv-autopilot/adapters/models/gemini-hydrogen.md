---
model: gemini-hydrogen
agent: antigravity
effort: high
ui: được (vòng sửa theo finding sạch; vòng đầu dời, tách giao diện sót hệ quả khi spec không liệt kê thứ phải giữ)
backend: được (sửa code kèm test; job có trạng thái chưa đo, giao neon)
speed: nhanh (builder ~14 phút mỗi lượt; dựng một precheck Python 6–23 phút, sửa sau review 9–14 phút)
source: 4 phiên (3 PR Python cùng spec với carbon; 9 lượt builder giao diện, job, DAX, dbt; 4 lượt reviewer); công bố của Google: https://antigravity.google/blog/gemini-4-hydrogen-in-google-antigravity
---

# gemini-hydrogen

Làm **builder** mặc định (`stages/build.md` § 2 **Chọn model**), và làm **reviewer** mặc định khi chọn agy (`stages/review.md`); đường nhạy cảm là `gemini-neon` (`gemini-neon.md`). Spawn: `--agent antigravity --model gemini-4-hydrogen --effort high` (`../antigravity.md`).

## Giao gì / Không giao gì

- **Giao:** Mọi việc checklist ở `stages/build.md` § 2 trả lời "không" cả ba câu, khi spec đủ hợp đồng, `file:dòng`, hành vi phải canh; review mặc định khi chọn agy (`stages/review.md`).
- **Không giao:** Việc checklist có một câu "có"; vòng sửa dài phải nén context thì chia worker.
- **Điểm yếu:** Bám spec, gửi thiết kế trước khi sửa, nhưng vòng 1 vẫn lọt lỗi logic biên (timeout, rớt tin, nhân đôi) — sửa gọn trong một vòng. Vòng đầu dời, tách giao diện sót hệ quả (mất bộ lọc, mất dòng con, lệch số), nên hợp đồng của việc đó liệt kê thứ phải giữ nguyên và số phải khớp; vòng sửa theo finding thì sạch. Không tự chặn side effect trong test (gọi `osascript` thật) nếu spec không đòi.
- **Reviewer:** finding đúng, kèm output thô; tự chạy lại cả bộ test (~15 phút) nếu spec không cấm.

## Phải nói rõ trong spec

Chỉ câu lệnh bị chặn ở `../antigravity.md`.

## Review gì

- Đối chiếu thiết kế và nghiệm thu như mọi dòng model (`stages/build.md` § 1, `stages/review.md`).
- Spec luôn kèm câu chặn side effect trong test (`stages/build.md` § 2).
