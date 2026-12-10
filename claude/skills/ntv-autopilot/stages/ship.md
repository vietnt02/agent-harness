# Ship: merge và production

**Merge và production** (§ Ship, dưới): coordinator đọc toàn bộ diff từ lần đọc trước tới
đúng SHA sẽ merge và chạy check của repo trên SHA đó. "Đã deploy/đã ghi" chỉ nhận khi đọc lại đích
(n8n: workflow trên instance; DAG: trạng thái task). Còn `CHƯA kiểm` về hành vi chạy trên production: không
merge, kiểm thật trước hay hỏi user. Lệnh ghi production không giao worker.

**Gate và ship theo đợt** (repo mà push lên nhánh chính chạy pipeline, có deploy hay không; `lessons.md`):

- Trước lần push để ready (draft đầu push ngay cho reviewer): `git fetch`, merge `origin/<base>` nếu thiếu, test local,
  rồi mới push, để CI chạy một lần trên đúng bản sẽ merge (hook `push-base-reminder`). Ở
  gate vẫn kiểm `git merge-base --is-ancestor origin/<base> <head>`; thiếu thì trả người làm merge base.
- Đọc test nào thật sự đã chạy (số ca, file được chọn), không chỉ exit code.
- Gộp các PR sẵn sàng lên một nhánh local từ base mới nhất, test một lần, kết luận từng PR; PR conflict
  chỉ bỏ PR đó, phần còn lại vẫn đi.
- Đóng băng đợt lúc bắt đầu check: PR tới sau vào đợt kế. Trước khi đóng băng, không PR nào trong đợt
  chứa head đang giữ lại (`git merge-base --is-ancestor <head-giữ> <head-PR>`).
- Mỗi đợt một lần push lên nhánh chính, qua một PR/MR tích hợp, để pipeline chạy một lần trên đúng bản gộp.
- PR/MR kế tiếp (đợt sau, hay của phiên khác) chỉ merge khi pipeline nhánh chính của lần merge trước đã xanh;
  đỏ thì dừng loạt, chỉ PR sửa hay revert chỗ đỏ được merge. Giao phiên khác merge thì chép câu này vào tin.

## Ship

- Once a deploy is green, read what now runs on production (the deployed code, workflow or config)
  and open both the changed page and one outside the change that shares its platform (a report beside
  the new one) before reporting done. Either page still off from what it should show once the deploy
  reports green, a "loading"/"updating" state included → take the faster way back to right: cause not
  yet proven on that runtime's logs, or the fix ships slower than a revert → revert first and debug on
  the reverted state; cause proven and the fix ships as fast (a revert that goes through the same
  pipeline is no faster) → fix forward, checked as `stages/build.md` § 7 (Verify) asks. Never wait one out on a revertible
  deploy.
