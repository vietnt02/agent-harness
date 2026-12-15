---
model: gemini-carbon
agent: antigravity
effort: high
ui: chưa rõ
backend: chưa rõ
speed: chậm (effort high: mỗi lượt nghĩ 20–45 giây; cùng spec dựng precheck Python: 55 phút, gấp ~2,4 lần hydrogen)
source: 4 phiên (2 worker rà chỉ-đọc dữ liệu; 1 dựng so cùng spec với hydrogen; 2 phản biện; 1 soi lại bản sửa video)
---

# gemini-carbon

Vai theo `stages/build.md` § 2 **Chọn model** (gói Ultra): phản biện thiết kế, nội dung (song song
Hydrogen), nghiệm thu media phải xét cả có hợp lý không. Không làm builder: vì giá và tốc độ, không vì
chất lượng (một lần so builder là quá ít để kết luận). Mỗi nhận định dưới ghi số lượt làm căn cứ (`n=`).

## Giao gì / Không giao gì

- **Phản biện (n=2):** thấy điều model khác bỏ sót (kiểu câu hỏi, lỗi "diễn đạo", vùng AI hay vẽ hỏng, 3 chỗ docs mâu thuẫn); lần 1 có 4 điểm đúng, 1 sai (bảo không có tài liệu khi có); lần 2 có một chi tiết phụng vụ sai mà Hydrogen chỉ ra. Vì vậy phản biện chạy song song hai model.
- **Soi lại bản sửa media (n=1):** đo vết cắt bằng sai khác điểm ảnh, đo đúng độ dài một chi tiết mà Hydrogen đo sai.
- **Builder (n=1, cùng spec với hydrogen):** chậm hơn ~2,4 lần, PR có ba lỗi chặn merge, phải đóng.
- **Rà chỉ-đọc (n=2):** không có kế hoạch duyệt trước thì dò rộng ra ngoài đích spec nêu, nghĩ lâu, viết lại lệnh `python3 -c` hỏng dấu nháy; chặng này là việc của subagent rà (`stages/build.md` § 1).

## Phải nói rõ trong spec — câu chèn sẵn vào `--spec`

Câu lệnh bị chặn và câu giới hạn media ở `../antigravity.md`; khi làm worker research thêm:

       Mỗi kết luận dẫn nguồn đã mở (URL tài liệu, `file:dòng`, output lệnh dán nguyên); thứ chưa mở được thì ghi "chưa xác minh" ngay tại chỗ.
