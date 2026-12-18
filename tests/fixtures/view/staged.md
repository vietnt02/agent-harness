---
status: draft
session: s-5
cwd: /x
---

# Plan mẫu ba phần

## 1. Làm gì
Trước và sau:
- Đọc plan · trước: file dài · sau: trang ba phần
Việc sẽ làm:
Repo `vietnt02/agent-harness`, một PR (tier A):
1. Thêm trang plan · tier: A — chốt làm
   `core/scripts/view.cjs`
2. Ép đẩy nhánh thử `feat/x` · force push: feat/x · tier: C — chốt làm
Không làm:
- Merge PR (bạn: "chưa merge").

## 2. Được mất và cách kiểm
Chi phí: 1 lượt reviewer.
Từ khi nào: từ lúc merge.
Đường lui: revert PR.
Hợp đồng đầu ra: không đổi hợp đồng.
Rủi ro và cách chặn:
- Trang thiếu dòng · chặn bằng: test đối chiếu · tầng: test của repo · ai kiểm: Claude
- Trang sai trên máy bạn · chặn bằng: bạn mở tab · tầng: tab Orca · ai kiểm: bạn
Cần sẵn:
- Orca chạy · kiểm: `orca status` → running · sẵn: có
- Token VPS · kiểm: `ls ~/.ssh` → thiếu · sẵn: trước duyệt
Kỹ thuật:
- Giả định: trang sinh từ `.md` không lệch nội dung.
- Thiết kế: `core/scripts/view.cjs` dựng trang.
- Thư mục: `/tmp/demo-repo`
- Playbook: skip: việc nhỏ
- Nguyên tắc: không
- Manifest: Claude tự làm.

## 3. Cần bạn quyết
1. Gom hai PR? · đề xuất: gom vì CI chạy một lần · chọn: gom | tách
