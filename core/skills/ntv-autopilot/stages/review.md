# Review: độc lập và nghiệm thu

## Ai review

Đọc từ trên xuống, dòng đầu tiên khớp thắng:

| Thay đổi | Review |
|---|---|
| Chữ agent tự nạp ở `agent-harness` (`CLAUDE.md`, `rules/`, skill, câu nhắc của hook), dù ai viết | Claude subagent `general-purpose`, context mới, effort high; code harness (hook, script, test) theo các dòng dưới, PR có cả hai: hai reviewer, cùng PR |
| Doc kể lại một sự cố hay cuộc điều tra | Không có reviewer |
| Doc nói một dự án hay code của nó chạy thế nào, cách vận hành | Review đối chiếu với code đó |
| Việc nhỏ (`SKILL.md`), kể cả khi chạm dữ liệu người khác đọc | Không có reviewer; so output trên bản sao thay thế (`SKILL.md`) |
| Coordinator tự viết: dưới 30 dòng (không tính test, CSS), không phải chữ agent nạp, không trên đường nhạy cảm, có bằng chứng đúng tầng (UI: ảnh; logic: test đỏ rồi xanh) ghi ở report | Không có reviewer |
| Coordinator tự viết, mọi trường hợp khác | Một reviewer độc lập |
| Worker viết, diff logic dưới 30 dòng (không tính test, doc, lockfile) và không trên đường nhạy cảm | Coordinator chấm (không phải tác giả) |
| Worker viết, mọi trường hợp khác | Một reviewer độc lập |

**Đường nhạy cảm** (định nghĩa duy nhất), xét theo thứ diff đổi: cách tính hay ghi tiền, quyền truy cập,
dữ liệu riêng tư, migration, tin gửi khách, SQL ghi dữ liệu người khác đọc, BI, worker làm UI. Ví dụ biên:
chỉ đổi phạm vi đọc của một job tiền là mức thường. Trên đường nhạy cảm, nghiệm thu thêm phép so số với
nguồn trên bản sao dữ liệu, thay cho reviewer thứ hai: phép so cơ học bắt sai số chắc hơn một lượt đọc diff.

Hành vi của harness được kiểm bằng worker Orca tương tác, không bằng `claude -p`. Brief review hook nêu
lệnh agent thật sự gõ, không săn đường vòng (`ntv-kaizen`).

Model của reviewer và quota: `stages/build.md` § 2 **Chọn model**. Effort high ở mọi vòng.

## Cách review

- **Độc lập**: context mới, không phải phiên của tác giả hay fork của nó; chỉ nhận brief
  (`templates/review-brief.md`: diff, Scope, Nghiệm thu, câu hỏi cố định), không nhận hội thoại, lập
  luận hay báo cáo của tác giả; brief không gợi kết luận. Chạy trên worktree detached tạo trước ở đúng
  SHA, giao bằng `--worktree path:`. User còn đang chỉnh thì chưa giao.
- **Một reviewer mỗi PR**, gộp review và nghiệm thu: worker build thì reviewer đọc diff, coordinator chạy
  nghiệm thu; coordinator build thì reviewer vừa đọc diff vừa chạy nghiệm thu. Giao khi builder push draft
  đầu; gom finding và lỗi test vào một lần sửa.
- **Vòng 1** là lượt duy nhất đọc cả diff, báo mọi thứ thấy, không lọc theo mức độ trừ khi user yêu cầu.
- **Vòng 2**: reviewer mới, cùng mức model, nhận danh sách finding và bản sửa (diff từ SHA vòng 1 tới SHA
  mới, cộng chỗ đọc hay ghi giá trị bản sửa đổi), không nhận lập luận vòng 1; trả lời mỗi finding đã sửa
  đúng chưa và bản sửa có làm sai chỗ nó chạm không (các câu hỏi cố định chỉ hỏi lại khi bản sửa chạm tới
  chúng); chỉ liệt kê lỗi chặn merge. Coordinator tự kiểm vòng
  2 thay reviewer chỉ khi đủ cả ba: bản sửa do worker viết, dưới 30 dòng, không trên đường nhạy cảm.
- Tối đa 2 vòng; builder trượt cả hai: `stages/build.md` § 2 Chọn model.
- Finding coordinator tự gửi worker dẫn `file:dòng` cả nơi sinh lẫn nơi đọc giá trị, hoặc kèm một ca chạy
  thật. Coordinator quyết từng finding, đối chiếu ít nhất một bằng chứng với nguồn thật; PASS của reviewer
  chỉ là đầu vào.

## Mỗi finding làm gì

| Finding | Làm gì |
|---|---|
| Diff làm sai output thật lúc dùng bình thường | Sửa, chặn merge |
| Trái một câu trong `AGENTS.md`, `docs/` của repo (cả khi đúng thiết kế của coordinator) | Sửa, chặn merge; không muốn sửa thì hỏi user kèm lý lẽ |
| Test mới hay sửa vẫn xanh khi chèn lỗi | Sửa, chặn merge |
| Đúng logic mà lệch chuẩn của nghiệm thu | Trả về người làm kèm bằng chứng, chặn merge |
| Một mục nghiệm thu trượt trên đường nhạy cảm | Chặn cả khối |
| Chỉ dựa vào một tiêu chí kỹ thuật của issue, không làm kết quả tốt hay an toàn hơn | Hỏi user kèm lý lẽ; đang chạy plan thì park, PR chờ câu trả lời |
| Còn lại | Coordinator quyết sửa hay không; không sửa thì ghi "giới hạn đã biết" vào PR và báo user trong report (`Quyết định thay bạn`) |

## Nghiệm thu

User chỉ nhận bản đã qua nghiệm thu.

- Bắt đầu từ sản phẩm, không từ báo cáo của người làm; mặc định còn ít nhất một lỗi chưa ai thấy.
- Bước kiểm chính phải đỏ được trên bản base.
- Các bước kiểm cơ học do người không phải tác giả chạy; mỗi mục một kết luận kèm bằng chứng.
- Cách kiểm theo loại sản phẩm: `ntv-test`. Tối thiểu: UI chụp desktop và mobile cạnh màn mẫu; data so
  số dòng và tổng theo từng nhóm khoá với nguồn; BI tự tính lại vài con số từ nguồn bằng query riêng,
  bố cục đọc từ file định nghĩa.
