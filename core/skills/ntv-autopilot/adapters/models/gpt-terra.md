---
model: terra
agent: codex
effort: high
ui: chưa rõ
backend: chưa rõ
speed: 10–25 phút một lượt review ở `high`
cost: 1 / 5 USD mỗi 1 triệu token vào / ra (bằng nửa sol)
source: catalog Codex (`gpt-6.1-terra`, context 500K) + 15 lượt review MR ở `high`, vài lượt ở `xhigh`
---

# gpt-terra

Làm **reviewer** khi user chọn Codex (`stages/build.md` § 2 Chọn model; `gpt-sol` không dùng). Không làm builder
trừ khi user chỉ định. Spawn: `--agent codex --model <slug> --effort high` (`~/.codex/models_cache.json`).

## Giao gì / Không giao gì

- **Giao:** Review diff theo Scope và Nghiệm thu (`stages/review.md`), mức mặc định.
- **Chất lượng review đạt:** finding có bằng chứng, chưa thấy finding sai, việc không chạy được thì ghi "CHƯA
  kiểm". Reviewer mặc định báo PASS mà lỗi lọt ra production → báo user, đề xuất thêm loại việc đó vào định nghĩa đường nhạy cảm (`stages/review.md`).
- **Yếu: tự dừng trước khi hết checklist** (6/15 lượt ở `high`; `xhigh` vẫn còn lượt dừng sớm). Không phải
  hết context: model tự kết thúc lượt. Chữa bằng lượt nhỏ và file kết quả (dưới), không bằng effort; phần
  chưa xong giao một reviewer mới.

## Phải nói rõ trong spec

Mỗi lượt tối đa 3–4 việc nghiệm thu; danh sách dài hơn thì chia phần, mỗi phần một reviewer mới (ngoại
lệ của "một reviewer mỗi PR", `stages/review.md`); spec liệt kê đúng phần của lượt đó. Lượt đầu đọc cả diff và trả lời
các câu hỏi cố định (`templates/review-brief.md`); các lượt sau chỉ làm phần nghiệm thu của mình.

      Dán nguyên findings kèm output thô và `file:dòng`; không lọc theo mức độ ở vòng 1.

      Tạo ngay file kết quả ngoài repo, mỗi việc một dòng, cập nhật sau từng việc; chỉ báo xong khi mọi dòng
      có kết luận.

      Đọc file theo đoạn, không in cả file lớn (output mỗi lệnh bị cắt ở 10 nghìn token). Script dài ghi ra
      file rồi chạy, không dùng `python -c` qua PowerShell; đọc file bằng UTF-8.
