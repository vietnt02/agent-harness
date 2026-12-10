# Review: độc lập và nghiệm thu

**Review.** Logic, skill hay rule coordinator tự viết hay sửa, trừ thay đổi nhỏ: dưới 30 dòng (trừ test,
CSS; doc vận hành theo mục Docs), không phải chữ Claude Code nạp hay đường nhạy cảm, có bằng chứng đúng tầng (UI: ảnh;
logic: test đỏ rồi xanh), ghi ở report; diff logic của worker từ 30 dòng (trừ test, doc,
lockfile), dưới mức đó coordinator chấm vì không phải tác giả; hoặc task chạm tiền, thư gửi khách, dữ
liệu người khác đọc, BI, hay worker làm UI → có reviewer trước khi merge. Việc nhỏ (`SKILL.md`) không có reviewer.

- **Độc lập là bắt buộc:** context mới, không phải phiên của tác giả hay fork của nó; nhận diff, Scope,
  mục Nghiệm thu và các câu hỏi cố định, không nhận hội thoại, lập luận hay báo cáo của tác giả; brief
  không gợi kết luận; chạy trên worktree detached tạo trước ở đúng SHA, giao bằng `--worktree path:`, không
  trên worktree của tác giả. User còn chỉnh: chưa giao, một lượt khi user chốt.
- **Một worker độc lập mỗi PR** (gộp review và nghiệm thu): worker build → reviewer đọc diff, coordinator
  (không phải tác giả) chạy các bước nghiệm thu; coordinator build → một worker vừa đọc diff vừa chạy
  nghiệm thu. Giao ngay khi builder push, song song lượt test của builder; gom finding và lỗi test một
  lần sửa trước ready.
- **Model theo mức và quota lúc giao, không bắt buộc khác dòng với tác giả:** mặc định agy
  `gemini-4-hydrogen` hay Codex `gpt-6.1-terra`; đường nhạy cảm, xét theo thứ diff đổi (cách tính hay ghi
  tiền, quyền truy cập, dữ liệu riêng tư, migration, tin gửi khách, SQL ghi dữ liệu người khác đọc; chỉ
  đổi phạm vi đọc của một job tiền là mức thường) agy `gemini-4-neon`, hết quota thì Codex terra;
  `gpt-sol` không dùng; cả hai còn quota → agy. Không model nào còn quota → hỏi user (`stages/build.md` § 2). Cài chưa: `orca agent installed`. Đọc quota: agy
  `MSYS_NO_PATHCONV=1 agy -p "/usage"` (dòng `Gemini Models`); Codex `rate_limits` (`primary` 5 giờ và `secondary` tuần: `used_percent`, `resets_at`)
  ở log phiên mới nhất dưới `~/.codex/sessions/`; không đọc được thì giao, hết quota thì chuyển model kế.
  Đổi theo quota làm luôn, ghi vào report. Effort high ở mọi model, mọi vòng.
- **Chữ Claude Code tự nạp** ở `agent-harness`: `CLAUDE.md`, `rules/`, skill, câu
  nhắc hook gửi agent, dù ai viết: reviewer là Claude subagent `general-purpose` context mới, effort high —
  chỉ Claude đọc nó như agent. Code harness (hook, script, test) theo mức trên; PR có cả hai thì tách thành hai PR. Review hook:
  brief nêu lệnh agent thật sự gõ, không săn đường vòng (`ntv-kaizen`). `CLAUDE.md`, `AGENTS.md`, `.claude/` của repo khác: reviewer theo mức trên.
- **Đường nhạy cảm**: một worker (mức trên), nghiệm thu so số với nguồn trên bản sao dữ liệu thay cho
  reviewer thứ hai: phép so cơ học bắt sai số chắc hơn một lượt đọc diff nữa.
- Docs: phần kể lại một sự cố hay cuộc điều tra không cần reviewer; phần nói một dự án hay code của nó
  chạy thế nào, hay cách vận hành nó, được review đối chiếu với code đó.

Reviewer nhận brief theo `templates/review-brief.md`: diff, Scope, mục Nghiệm thu và các câu hỏi cố
định: lượt chạy xấu nhất (số item tối đa × thời gian đo trên lần chạy thật) có lọt trần thời gian của
runtime không; tiến trình nào khác (nút bấm, lịch, webhook) ghi hay gửi cho cùng bản ghi trong cùng
khoảng thời gian; và với diff sửa lỗi: hệ thống sai đầu tiên ở đâu (`file:dòng`), bản sửa có nằm đúng
chỗ đó không, chỗ nào khác cùng lỗi (`principle-fix-root-causes`). Spec reviewer đòi dán nguyên findings kèm output
thô và `file:dòng`; finding coordinator tự gửi worker cũng dẫn `file:dòng` cả nơi sinh lẫn nơi đọc
giá trị, hoặc kèm một ca chạy thật. Phạm vi reviewer cố định (user chốt): diff, các câu hỏi trên và
bằng chứng; vòng 1 là lượt duy nhất đọc cả diff và báo mọi thứ thấy, không lọc theo mức độ trừ khi user
yêu cầu; chỉ chạy lần đỏ của test mới trên code chưa sửa, không chạy lại bộ test builder đã dán
output (CI chạy nó); vòng 2 là reviewer mới cùng mức model (`worker-start`, không gửi vào reviewer cũ: `lessons.md`), nhận danh sách finding và bản
sửa, không nhận lập luận vòng 1; bản sửa do worker viết, dưới 30 dòng, ngoài đường nhạy cảm thì coordinator
tự kiểm vòng 2.
Vòng 2 chỉ đọc bản sửa (diff từ SHA vòng 1 tới SHA mới, cộng chỗ đọc hay ghi giá trị
mà bản sửa đổi), trả lời mỗi finding đã sửa đúng chưa và bản sửa có làm sai chỗ nó chạm không (các câu
hỏi cố định chỉ hỏi lại khi bản sửa chạm tới chúng), chỉ liệt kê lỗi chặn merge. Coordinator quyết từng
finding và đối chiếu ít nhất một bằng chứng với nguồn thật; PASS của reviewer chỉ là đầu vào; trên việc
coordinator tự làm, finding không sửa thì đưa user xem kèm lý do, không tự gạt. **Tiêu chí dừng:** chỉ
finding làm sai output thật khi dùng bình thường mới chặn merge; finding chỉ dựa vào một tiêu chí kỹ thuật của issue mà
không làm kết quả tốt hay an toàn hơn thì hỏi user kèm lý lẽ, không tự sửa theo, không tự bỏ
(đang chạy plan: park, PR chờ câu trả lời); còn lại ghi "giới hạn đã biết" vào PR.
Sau khi thiết kế ổn định tối đa 2 vòng review; builder trượt cả hai thì theo **Chọn model** (`stages/build.md` § 2).

**Nghiệm thu** — user chỉ nhận bản đã qua nghiệm thu:

- Bắt đầu từ sản phẩm, không từ báo cáo của người làm; mặc định còn ít nhất một lỗi chưa ai thấy.
- Bước kiểm chính phải đỏ được trên bản base.
- Các bước kiểm cơ học do người không phải tác giả chạy (worker độc lập ở trên, hay coordinator khi worker
  build); nhận mục Nghiệm thu, không nhận báo cáo của tác giả; mỗi mục một kết luận kèm bằng chứng.
- UI: chụp desktop và mobile cạnh màn mẫu. Data: so số dòng và tổng theo từng nhóm khoá với nguồn.
  BI: tự tính lại 2–3 con số từ nguồn bằng query riêng; bố cục đọc từ file định nghĩa.
- Đúng logic mà lệch chuẩn là chưa xong: trả về người làm kèm bằng chứng chỗ lệch.
- Một mục trượt trên đường nhạy cảm (diff tính hay ghi tiền, gửi thư, ghi dữ liệu người khác đọc) chặn cả khối.
