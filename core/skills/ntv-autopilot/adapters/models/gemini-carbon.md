---
model: gemini-carbon
agent: antigravity
effort: high
ui: chưa rõ
backend: chưa rõ
speed: chậm (effort high: mỗi lượt nghĩ 20–45 giây; cùng spec dựng precheck Python: 55 phút, gấp ~2,4 lần hydrogen)
source: 3 phiên (2 worker rà chỉ-đọc dữ liệu; 1 dựng so cùng spec với hydrogen; 1 phản biện)
---

# gemini-carbon

Không còn là mặc định: chỉ làm **worker** khi user chỉ định (`stages/build.md` § 2).

## Giao gì / Không giao gì

- **Giao:** Task user chỉ định.
- **Phản biện (user chỉ định):** 4 điểm đúng, 1 sai (bảo không có tài liệu khi có).
- **Không giao / Điểm yếu:** Cùng spec với hydrogen: chậm hơn, PR có ba lỗi chặn merge, phải đóng. Không giao chặng rà chỉ-đọc (việc của subagent rà, `stages/build.md` § 1): không có kế hoạch duyệt trước thì dò rộng ra ngoài đích spec nêu, nghĩ lâu, viết lại lệnh `python3 -c` hỏng dấu nháy. Không làm reviewer, trừ khi user chỉ định (`stages/build.md` § 2).

## Phải nói rõ trong spec — câu chèn sẵn vào `--spec`

1. Khi làm worker (kèm câu lệnh bị chặn ở `../antigravity.md`):

2. Khi làm worker research:

       Mỗi kết luận dẫn nguồn đã mở (URL tài liệu, `file:dòng`, output lệnh dán nguyên); thứ chưa mở được thì ghi "chưa xác minh" ngay tại chỗ.
