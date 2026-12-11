# Bài học — cơ chế đã hỏng → luật

Luật của `ntv-autopilot` sinh ra từ một chỗ đã hỏng, mỗi luật kèm cơ chế làm nó cần thiết, để áp theo ý
chứ không theo chữ, và gỡ được khi cơ chế không còn. Không tên sự cố, không ngày (`ntv-kaizen`). Đọc
cùng `stages/build.md` trước manifest hay spec đầu tiên của phiên.

## Giao việc

- **Worktree mới chỉ thấy thứ đã push lên ref base** (thường `origin/main`), và không lỗi nào báo khi
  worker dựng trên base cũ → file coordinator soạn dở thì push trước, copy vào worktree, hoặc đưa thẳng
  vào spec (`--spec-file`).
- **Spec không dấu đọc ra nhiều nghĩa** ("dung": dùng, đừng, đúng, dựng) → spec viết có dấu.
- **Lỗi trích lại đúng chuỗi vừa gõ** (`'luna'`) là sai slug → slug tra lúc dispatch (`adapters/orca.md`).

## Thiết kế và review

- **Người duyệt plan của người khác bị neo vào cách họ đặt vấn đề**, không thấy phương án họ chưa từng
  nghĩ tới → coordinator tự thiết kế; việc khó đảo ngược thì có thêm một thiết kế độc lập để so
  (`stages/build.md` § 1).
- **Vá đúng triệu chứng mà issue nêu, trong code đã bị vá nối nhau, thì mỗi vòng review lộ một lỗ cùng
  lớp**: tiêu chí "khó đảo ngược" không bắt được việc đúng phạm vi mà sai tầng → plan ghi `Vấn đề:` viết
  lại không theo khung issue, đọc `git log` các file sẽ chạm, kiểm giả định của bản sửa
  (`stages/plan.md` bước 3, Method); vòng sửa thứ hai thì spec có `Giả định:` (`stages/build.md` § 1).
- **Reviewer nhận lập luận hay báo cáo của tác giả thì đi theo lập luận đó** → review độc lập: context
  mới, chỉ nhận sản phẩm, Nghiệm thu và câu hỏi cố định, brief không gợi kết luận (`stages/review.md`).
- **Mỗi lượt spawn tốn nạp lại cả harness, và một reviewer dùng lại dễ xác nhận chính finding của nó** →
  mỗi PR một worker độc lập; đường nhạy cảm thêm phép so số với nguồn thay vì reviewer thứ hai; vòng 2 là
  reviewer mới chỉ đọc bản sửa (`stages/review.md`).
- **Cổng "head chứa base" đặt ở gate thì mỗi nhánh chậm base trả CI hai lần** → merge base trước mỗi lần
  push lên nhánh sắp merge (`stages/ship.md`).

- **Code tham khảo bị chép làm đặc tả**, schema chỉ lộ khi dữ liệu đã lên kho →
  `Hợp đồng đầu ra` chốt trước gate (`stages/plan.md`).

## Máy và ship

- **Đỉnh RAM đến từ các lệnh nặng chạy cùng lúc** (build, cả bộ test, cài deps), còn chờ theo ngưỡng
  tải thì không biết bao giờ tới lượt → lệnh nặng chờ lượt qua slot dùng chung
  (`~/.claude/scripts/heavy.cjs`), slot nhả ngay khi lệnh xong (`stages/build.md` § 2).
- **Dev server hay lệnh watch chạy suốt task**, giữ slot thì chặn mọi lệnh nặng khác tới khi nó tắt → dev
  server và lệnh watch không qua slot; RAM của nó do chốt áp lực bộ nhớ chặn (`stages/build.md` § 2).
- **RAM của máy phụ thuộc loại lệnh worker đang chạy hơn số worker**: nhiều worker chỉ chờ model thì
  nhẹ, vài worker cùng build thì nặng → không cap cố định theo số worker; lệnh nặng qua slot, chỉ ngừng
  giao thêm khi áp lực bộ nhớ ở mức 4 (`stages/build.md` § 2).
- **Mỗi lần push lên nhánh deploy là một lần build production** → mỗi đợt một lần push, qua một PR tích
  hợp (`stages/ship.md`).
- **Mỗi PR xanh trên base của nó, nhưng bản gộp của nhiều PR merge liền nhau chưa từng chạy CI**, và
  pipeline nhánh chính của PR trước còn bị lượt sau huỷ, nên đỏ thì không biết PR nào gây ra → gộp một lần,
  hoặc chờ nhánh chính xanh rồi mới merge PR kế (`stages/ship.md`).
- **Đợt cứ lớn thêm trong lúc check đang chạy**, nên kết quả check không còn khớp thứ được ship →
  đóng băng đợt lúc bắt đầu check (`stages/ship.md`).
- **Bỏ số một PR ra khỏi đợt không bỏ được commit của nó** khi một PR khác dựng trên nó → trước khi
  đóng băng, không PR nào chứa head đang giữ lại (`stages/ship.md`).
- **Một bộ lọc test có thể không chọn ca nào mà runner vẫn báo xanh** → đọc test nào thật sự đã chạy,
  không chỉ exit code (`stages/ship.md`).
