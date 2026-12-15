---
model: gemini-neon
agent: antigravity
effort: high
ui: chưa đo
backend: tốt (job có trạng thái, thử lại: lần đúng nguyên nhân gốc; vòng đầu xử lý lỗi quá rộng)
speed: builder 11–25 phút/lượt, sửa ~4 phút; giá ~1,5 lần hydrogen
source: 11 phiên (13 lượt builder: trạng thái, ghi Base/D1/POS/Lark; 14 lượt reviewer)
---

# gemini-neon

Làm **builder** khi checklist ở `stages/build.md` § 2 **Chọn model** có một câu "có", hay hydrogen trượt hai vòng, và làm **reviewer** đường nhạy cảm khi chọn agy (`stages/review.md`). Spawn: `--agent antigravity --model gemini-4-neon --effort high` (`../antigravity.md`).

## Giao gì / Không giao gì

- **Giao:** Việc checklist có câu "có" (ghi nơi không dựng lại được từ nguồn, trạng thái giữa các lần chạy, thử lại); review đường nhạy cảm (`stages/review.md`).
- **Điểm mạnh:** Sửa tận gốc logic trạng thái và thử lại; tự kiểm giả định trên API thật; tự tìm lỗi cùng lớp ngoài finding, ca biên khi ghi; giữ phạm vi, `ask` đúng lúc.
- **Điểm yếu:** Xử lý lỗi nó tự thêm ở vòng đầu quá rộng (mọi 403 là repo archive, rồi đè bản ghi dở), gộp bắt lỗi đọc và ghi; vòng 1 lọt timeout, biến môi trường kế thừa; test có khi yếu. Đắt hơn hydrogen: checklist không có câu "có" thì không giao, trừ khi hydrogen trượt 2 vòng.
- **Reviewer:** 4–20 finding vòng 1, đúng, tái hiện chạy thật; bắt lỗi trích nguồn tinh vi, nhưng một lượt vẫn sót: so cơ học với nguồn; spec không cấm thì chạy cả bộ test (~20 phút).

## Phải nói rõ trong spec — câu chèn sẵn vào `--spec`

Khi làm builder (kèm câu lệnh bị chặn ở `../antigravity.md`):

      Mỗi nhánh xử lý lỗi mới nêu điều kiện hẹp nhất kèm nguồn (API trả gì, khi nào); bắt lỗi đọc và bắt lỗi ghi tách riêng.

## Review gì

- Đối chiếu thiết kế và nghiệm thu như mọi dòng model (`stages/build.md` § 1, `stages/review.md`).
- Soát từng nhánh xử lý lỗi nó tự thêm: điều kiện có hẹp đúng nguồn không, có ghi đè bản ghi dở không.
