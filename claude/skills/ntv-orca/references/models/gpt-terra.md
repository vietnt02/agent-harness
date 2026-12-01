---
model: terra
agent: codex
effort: high
ui: chưa rõ
backend: chưa rõ
speed: chưa đo
source: catalog Codex (`gpt-6.1-terra`: "Efficient model that excels at visual understanding and computer use", context 500K); chưa có phiên nào
---

# gpt-terra

Làm **reviewer** mặc định khi chọn Codex (`SKILL.md` § 4); đường nhạy cảm là `gpt-sol`. Không làm builder
trừ khi user chỉ định. Spawn: `--agent codex --model <slug> --effort high` (`~/.codex/models_cache.json`).

## Giao gì / Không giao gì

- **Giao:** Review diff theo Scope và Nghiệm thu (`SKILL.md` § 4), mức mặc định.
- **Chưa đo:** Chất lượng review. Ghi vào đây sau các lượt đầu: finding thật, finding sai, lỗi lọt qua
  PASS. Reviewer mặc định báo PASS mà lỗi lọt ra production → loại việc đó lên đường nhạy cảm.

## Phải nói rõ trong spec

      Dán nguyên findings kèm output thô và `file:dòng`; không lọc theo mức độ ở vòng 1.
