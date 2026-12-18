---
status: draft
session: s-1
cwd: /x
---

# Sửa hook nhắc sai "chạy" và gom PR

## Goal
Bớt lời nhắc sai cho Viet.

## Hợp đồng đầu ra
không đổi hợp đồng
Phạm vi dòng: skip: không có dữ liệu

## Business impact
- Bớt lời nhắc sai; mọi bước tier C ghi đủ chữ ở cổng.
- Chi phí: 1 lượt reviewer agy.
- Rủi ro thấp. Đường lui: revert PR.

## Method
Vấn đề: hook nhắc sai.
Playbook: skip: việc nhỏ
Nguyên tắc: không: việc nhỏ

## Minh hoạ
```flow
agent-harness: Worktree -> Sửa hook -> ✓ Merge
VPS: ! Deploy lên VPS
```

| Trước | Sau |
|---|---|
| nhắc 11 lần | nhắc 1 lần |

## Actions
Repo `vietnt02/agent-harness`, worktree mới từ `origin/main`, một PR (tier A):
1. `core/hooks/rules-budget.cjs`: không tiêu lời duyệt khi chỉ ghi dòng `approved:`. Fixture: 4 ca. — chốt làm
2. Đổi lint · đích: core/hooks/lib/artifact-lint.cjs · tier: A — chốt làm
   dòng thụt vào thuộc bước 2, có "ngoặc kép" và <thẻ> & ký tự lạ
Máy VPS `alomix-vps`:
3. Merge `x` → deploy VPS (tier C) — chốt làm
4. Bỏ hook cũ: Viet "không cần" — chốt không làm
5. Đổi tên nhánh mặc định (chưa quyết)

## Files and repos
- `vietnt02/agent-harness`: `core/hooks/rules-budget.cjs`

## Done when
- Hook xanh trên fixture · tầng: test · ai kiểm: Claude (test) → đạt: CI xanh
- Trang hiện trên điện thoại · tầng: điện thoại · ai kiểm: bạn (link PR)

## Test strategy
- Fixture đỏ trước, xanh sau.

## Prerequisites
- Orca chạy · kiểm: `orca status` → running · sẵn: có
- Token VPS · kiểm: `ls ~/.ssh` → thiếu · sẵn: trước duyệt

## Manifest
- Builder: Claude.

## Defaults
- Tên nhánh: `fix/hook`.

## Không làm
- Hook chặn `agy -p`: Viet "chỉ thêm một dòng".

## Open questions
1. Gom hai PR thành một? · đề xuất: gom vì CI chạy một lần · chọn: gom | tách
2. Thêm lint mới cho plan cũ? Đề xuất: không, vì plan cũ không đổi nữa.
