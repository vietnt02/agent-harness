# Ship: merge và production

Lệnh ghi production không giao worker. Revert hay sửa tiếp khi production sai: `CLAUDE.md`
§ Irreversible actions; một thay đổi chạy trên runtime khác còn `CHƯA kiểm` thì không merge (`CLAUDE.md`
§ Verification and claims).

## Trước merge

- Coordinator đọc toàn bộ diff từ lần đọc trước tới đúng SHA sẽ merge và chạy check của repo trên SHA đó.
  Đọc test nào thật sự đã chạy (số ca, file được chọn), không chỉ exit code.
- Head phải chứa base mới nhất, để CI chạy một lần trên đúng bản sẽ merge: trước mỗi push sau draft đầu,
  `git fetch`, merge `origin/<base>` nếu thiếu, test local, rồi mới push (hook `push-base-reminder` nhắc); ở gate kiểm
  `git merge-base --is-ancestor origin/<base> <head>`, thiếu thì trả người làm merge base.
- Một khối việc một nhánh, một PR mỗi repo; user sửa phạm vi giữa chừng: hỏi hết điểm còn mở, rồi thêm
  commit vào PR chưa merge, hay gom vào một PR mới mỗi repo nếu đã merge.
- **Ship theo đợt** (mọi repo có CI, `lessons.md`):
  - gộp các PR sẵn sàng lên một nhánh local từ base mới nhất, test một lần, kết luận từng PR; PR
    conflict chỉ bỏ PR đó;
  - đóng băng đợt lúc bắt đầu check, PR tới sau vào đợt kế; trước khi đóng băng, một PR bị giữ lại khỏi
    đợt thì không PR nào trong đợt được chứa commit của nó
    (`git merge-base --is-ancestor <head-PR-giữ-lại> <head-PR-trong-đợt>` phải sai, đúng thì bỏ cả PR đó);
  - mỗi đợt một lần push lên nhánh chính, qua một PR/MR tích hợp (đợt chỉ một PR: chính PR đó, các ý khác vẫn áp);
  - PR/MR kế tiếp, của đợt sau hay phiên khác, chỉ merge khi pipeline nhánh chính của lần merge trước đã
    xanh; đỏ thì dừng loạt, chỉ PR sửa hay revert chỗ đỏ được merge. Giao phiên khác merge thì spec của
    nó chép câu này.

## Sau merge

- "Đã deploy" hay "đã ghi" chỉ nhận khi đọc lại đích: thứ đang chạy trên production (code, workflow trên
  instance n8n, trạng thái task của DAG).
- Mở cả trang đổi lẫn một trang ngoài thay đổi chung nền tảng (một báo cáo cạnh báo cáo mới) trước khi báo
  xong. Trang nào còn sai sau khi deploy báo xanh, kể cả trạng thái "loading"/"updating": làm theo
  `CLAUDE.md` § Irreversible actions: nguyên nhân chưa chứng minh trên log của runtime đó, hay bản sửa ra
  chậm hơn một lần revert, thì revert trước và gỡ lỗi trên bản đã revert; nguyên nhân đã chứng minh và
  bản sửa ra không chậm hơn revert (so thời gian thật; revert cũng đi qua cùng pipeline) thì sửa tiếp, kiểm như
  `stages/build-self.md` § Checks beyond `CLAUDE.md`. Không bao giờ ngồi chờ một deploy revert được.
