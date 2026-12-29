# agent-harness

Bộ cấu hình và harness dùng chung cho Claude Code và Agy (Antigravity, lệnh `agy`), hỗ trợ thiết lập môi trường phát triển nhất quán giữa các thành viên.

## Phạm vi của harness

Harness quản:
- Các symlink bộ cài tạo trong `~/.claude` và `~/.gemini/config` (file có sẵn ở đích được dời vào thư mục sao lưu trước), và phần nó ghi trong `settings.json`: các hook, `autoMode`, và từng biến `env` có trong `settings/claude-settings.shared.json` (biến khác của người dùng giữ nguyên). Biến hiện có: `CLAUDE_CODE_AUTO_BACKGROUND_TIMEOUT_MS`, lệnh foreground của hội thoại chính chạy quá 30 giây tự sang nền để user nhắn được cho agent; gỡ khi Claude Code hay Orca tự nhường lệnh đang chạy lúc tin của user tới. Bộ cài không tự gỡ biến đã đặt: bỏ khỏi repo thì xoá tay trong `settings.json` của từng máy.
- Các template phần riêng (`rules/mine/*`): chỉ tạo khi chưa có, không ghi đè.
- Rule, skill `ntv-*`, hook, script của chính repo này: chỉ chứa thứ đúng trên mọi máy.

Harness không đụng:
- Python, conda và package của máy. `claude/python/setup.sh` là bước tuỳ chọn, chỉ chạy khi người dùng tự gọi: nó dựng venv chung trong thư mục riêng; máy chưa có Python thì trỏ `python3`, `python` vào venv đó; máy đã có thì giữ nguyên Python đó, không thêm lệnh nào (chỉ `--take-over` mới thay); harness không kèm package nào và không bao giờ gỡ package trong venv chung.
- Luật riêng của một hệ thống (một VPS, một database, dữ liệu của một repo): nằm trong repo hay `knowledge/` của hệ thống đó; harness không thêm hook hay rule cho từng hệ thống.
- Dịch vụ chạy nền của hệ điều hành (LaunchAgent, crontab, login item) và mọi file, cấu hình khác của người dùng.

## Bố cục

- `core/`: phần dùng chung cho Claude Code và Agy: `CLAUDE.md`, `rules/`, `skills/`, `hooks/`, `scripts/`, `agents/`. Bộ cài nối vào `~/.claude/` (skill nối cả vào `~/.gemini/config/skills/`).
- `claude/`: phần chỉ Claude Code dùng (`python/`, `rules/agent-harness/identity.md`), cài vào `~/.claude/`.
- `agy/`: phần chỉ Agy dùng, cài vào `~/.gemini/config/`.
- `settings/`, `templates/`, `tools/`, `tests/`: cấu hình hook, mẫu phần riêng, công cụ và test của repo.

## Yêu cầu

- **Bắt buộc:**
  - Claude Code
  - Node.js (>= 18)
- **Tuỳ chọn:**
  - Agy (Antigravity, lệnh `agy`)
  - Orca multi-agent IDE

## Cài đặt

1. Clone repo:
   ```bash
   git clone <repo-url> agent-harness
   cd agent-harness
   ```

### Trên macOS / Linux
2. Chạy thử trước để xem các thay đổi dự kiến (không tác động hệ thống):
   ```bash
   ./install.sh --dry-run
   ```
3. Chạy cài đặt chính thức:
   ```bash
   ./install.sh
   ```
   *(Hỗ trợ tuỳ chọn `--home <dir>` nếu muốn cài đặt vào thư mục tuỳ chỉnh thay vì `$HOME`)*

### Trên Windows
- **Yêu cầu:** Node.js >= 18, Git for Windows (khuyến nghị), bật Developer Mode (Settings → System → For developers) để tạo symlink không cần quyền Administrator.
- **Lệnh cài đặt:**
   ```cmd
   node install.cjs --dry-run
   node install.cjs
   ```
   *(Hỗ trợ tuỳ chọn `--home <dir>` nếu muốn cài đặt vào thư mục tuỳ chỉnh thay vì `%USERPROFILE%`)*
- Trên Windows settings ghi hook dạng exec (command + args) nên không phụ thuộc Git Bash.

## Cập nhật

- Khi repo có thay đổi nội dung file: chỉ cần chạy `git pull`. Do các file được liên kết bằng symlink nên các thay đổi sẽ có hiệu lực ngay lập tức.
- Khi `settings/` đổi: chạy lại bộ cài (`./install.sh`, trên Windows: `node install.cjs`), vì phần này được chép vào `settings.json` chứ không phải symlink.
- Khi repo có thêm file mới hoặc thư mục skill mới: chạy lại `./install.sh` (trên Windows: `node install.cjs`) để tạo symlink cho các item mới (skill `ntv-*` được nối vào cả `~/.claude/skills/` và `~/.gemini/config/skills/`).
- Khi thêm một file trong `core/rules/agent-harness/`: chạy lại `./install.sh` (trên Windows: `node install.cjs`) để tạo symlink cho Claude. Bản cho `agy` ở `~/.gemini/config/rules/` do bridge tự đồng bộ ở mỗi lượt (`syncAgyRules`), kể cả khi sửa `~/.claude/rules/mine/*.md`.

### Kiểm sau cập nhật

Sau khi chạy bộ cài, kiểm từng file settings đang dùng, gồm cả bản riêng của IDE nếu có.

```sh
node tools/check-claude-profile.cjs ~/.claude/settings.json /path/to/profile/settings.json
```

Công cụ chỉ đọc, in số thứ tự file và các mục lệch so với checkout này. Nó so sự hiện diện của từng hook theo sự kiện, matcher, tên script và so phần `autoMode`. Mã thoát 1 khi có khác biệt hoặc không đọc được. Mục khác biệt có thể do tùy chỉnh riêng. Kiểm trước khi đồng bộ, giữ nguyên các thiết lập cá nhân. Chạy `claude auto-mode config` trong đúng profile để đối chiếu luật hữu hiệu. Kiểm tĩnh chưa chứng minh hook đã chạy hay classifier sẽ cho phép một lệnh.

Với thay đổi cách khảo sát hoặc duyệt, xem [bộ tình huống so sánh hành vi](docs/decision-checks/README.md). Các bài dùng dữ liệu giả, tách việc chạy model khỏi test CI.

Plan cũ thiếu `data-command` vẫn đọc được. Khi có câu hỏi xen giữa, ngoại lệ của plan cho lệnh Airflow hay Docker qua SSH cần đúng chuỗi lệnh đã trình trong bước C. Nếu thiếu, trình lại bước cần duyệt. Không tự thêm dấu vào plan đã duyệt. Hook chỉ phát hiện một số dạng lệnh và lời dừng. Vẫn cần kiểm quyền thực hiện, nơi nhận, đúng bản được duyệt và yêu cầu riêng của hệ đích.

## Gỡ bỏ / Khôi phục

- Trước khi ghi đè hoặc thay thế bất kỳ file/thư mục nào đã tồn tại, bộ cài sẽ tự động chuyển bản cũ vào thư mục sao lưu:
  `~/.claude/backups/harness-install-<YYYYmmdd-HHMMSS>/` (trên Windows: `%USERPROFILE%\.claude\backups\harness-install-<YYYYmmdd-HHMMSS>\`)
- Để khôi phục lại trạng thái trước khi cài đặt, chuyển các file tương ứng từ thư mục sao lưu về vị trí ban đầu trong `~/.claude/` hoặc `~/.gemini/config/` (hoặc `%USERPROFILE%\.claude\` và `%USERPROFILE%\.gemini\config\`).

## Các bước sau khi cài đặt

Điền thông tin cá nhân vào 4 file trong `~/.claude/rules/mine/` (đã được tạo từ template; cài lại không ghi đè; bộ cài tự bơm phẳng 4 file này sang `~/.gemini/config/rules/mine-*.md` cho `agy` và tự sao lưu gỡ `~/.gemini/config/GEMINI.md` cũ nếu có):
1. `~/.claude/rules/mine/identities.md`: Cấu hình tài khoản GitHub / GitLab tương ứng theo từng đường dẫn repo.
2. `~/.claude/rules/mine/user-profile.md`: Bạn là ai, vai trò, quyền hạn và cách bạn quyết định.
3. `~/.claude/rules/mine/machine.md`: Thông tin riêng của máy này: máy vào được đâu, điều không được làm trên máy.
4. `~/.claude/rules/mine/knowledge-index.md`: Chỉ mục kiến thức khi cần kích hoạt các file trong `~/.claude/knowledge/`.

### Python dùng chung

Harness không kèm phụ thuộc không phải requirement của chính nó (package Python cho skill ngoài, poppler, LibreOffice):
venv chung do `uv` quản, ban đầu chỉ có Python 3.12. Cần package thì tự thêm vào venv chung
(`uv pip install --python ~/.local/share/claude-python/.venv/bin/python3 <package>`, Windows: `…/.venv/Scripts/python.exe`; venv không có `pip`); chạy lại
`setup.sh` giữ nguyên các package đó.

Bước tuỳ chọn, dành cho máy chưa có Python dùng được (máy mới, hay Windows mà cả `python3` lẫn `python` chỉ là lối tắt
Microsoft Store). Máy đã có Python thì cứ dùng Python đó. Python cài từ python.org trên Windows chỉ có `python`, nên
`python3` vẫn là lối tắt Store; khi đó hoặc chạy bước 3 với `--take-over`, hoặc tự tạo `python3` cho Python của bạn.
Bộ cài không chạy bước này. Làm theo thứ tự, trên Windows trong Git Bash:
1. Cài `uv` đúng bản `required-version` của `claude/python/pyproject.toml` (hiện là 0.12.14):
   - macOS/Linux: `curl -LsSf https://astral.sh/uv/0.12.14/install.sh | sh`
   - Windows (chạy được trong Git Bash hay PowerShell): `powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/0.12.14/install.ps1 | iex"`

   Rồi mở terminal mới, kiểm `uv --version` ra `uv 0.12.14`.
2. Trong thư mục repo: `git pull`, rồi chạy lại bộ cài (`./install.sh`, Windows: `node install.cjs`) để có `~/.claude/python`.
3. Chạy:
   ```bash
   sh ~/.claude/python/setup.sh
   ```
   Máy đã có một `python3` hay `python` chạy được (không phải venv này) thì script in đó là Python nào và giữ nguyên,
   không hỏi: venv vẫn được dựng, Python của máy không bị đụng tới. Muốn thay: `sh ~/.claude/python/setup.sh --take-over`. Cuối lượt chạy, script in `claude-python OK: <đường dẫn venv>`.
4. Nếu đã thay: mở lại Orca, Claude và terminal, rồi kiểm trong terminal mới `python3 -c "import sys; print(sys.prefix)"`
   in đường dẫn venv (`~/.local/share/claude-python/.venv`).

Khi thay, script làm gì trên từng hệ:
- macOS/Linux: `python3`, `python` trong `~/.local/bin` gọi vào venv dùng chung.
- Windows (chạy trong Git Bash): `venv\Scripts` (có thêm `python3.exe`) được đưa lên đầu PATH user, trước Python cài cho
  riêng user và lối tắt Microsoft Store (Python cài cho mọi user nằm ở PATH hệ thống, đứng trước PATH user, nên vẫn thắng);
  script in PATH user cũ để gỡ. Mở lại Orca, Claude và terminal để PATH mới có hiệu lực.
  Khi không có Python cài cho mọi user, `python` lúc đó cũng là venv này: package cài bằng `pip` vào Python của user không còn thấy qua `python`.

### Máy mới: các bước agy phải làm tay

Bộ cài không làm được các bước dưới; thiếu bước nào thì worker agy không chạy được khi không có người:
- [ ] Skill Orca cho agy: `orca skills install --skill orca-cli --skill orchestration`, rồi kiểm `~/.gemini/config/skills/` có `orchestration` và `orca-cli` (các skill `ntv-*` do bộ cài nối sẵn từ `core/skills/`; không cài plugin `pstack` vào `agy`, `agy` đọc chung cache của Claude qua `~/.claude/scripts/pstack-path.cjs`).
- [ ] Hook trạng thái Orca cho agy: `orca agent hooks on`, rồi `orca agent hooks status` báo antigravity đã cài và `~/.gemini/config/hooks.json` có khối `orca-status`.
- [ ] Orca Settings → Agents → antigravity: **Chat**; Settings → Chat → Permissions for new chats: Approve for me (thiếu thì worker chat dừng ở thẻ xin quyền).
- [ ] Trong `~/.gemini/antigravity-cli/settings.json` (Orca chép file này vào thư mục phiên Chat), đặt `toolPermission: "always-proceed"` và `artifactReviewPolicy: "always-proceed"`; thiếu khoá sau thì plan của worker chờ người duyệt.
- [ ] Cho worker chạy terminal (đường lui khi lệch tài khoản): mở agy một lần và tắt thẻ "Introducing <model>" (Esc) trước khi giao worker chạy terminal; thẻ này có thể làm `worker-start` báo `agent_prompt_blocked`.
- [ ] Statusline (worker chạy terminal, đường lui khi lệch tài khoản): bộ cài link `agy/statusline-agy.cjs` vào `~/.gemini/config/statusline-agy.cjs`; trong `~/.gemini/antigravity-cli/settings.json` đặt `statusLine` là `{"type": "command", "command": "<node> <đường dẫn tới file đó>"}`. Orca chỉ coi agy là sẵn sàng khi dưới ô nhập có 1–3 dòng status, không dòng nào chứa `──`, `esc to cancel` hay `for shortcuts`, và không dòng nào có dạng `<model> · low|medium|high`.

## Các thành phần KHÔNG có trong repo

Repo này chủ động loại trừ các thành phần mang tính nội bộ hoặc phụ thuộc riêng:
- Bộ công cụ AgentKit (`ak-*` và các hook liên quan của nó). Repo không cần nó: guard secret (`core/hooks/secret-guard.cjs`) và statusline agy là bản của repo, chạy như nhau trên mọi máy, kể cả máy không cài AgentKit. Không chép file của AgentKit vào repo.
- Các skill riêng của Orca (`orchestration`, `orca-cli`; cài bằng lệnh ở **Máy mới: các bước agy phải làm tay**).
- Phần riêng của người dùng cho Agy: được bộ cài bơm phẳng từ `~/.claude/rules/mine/*.md` sang `~/.gemini/config/rules/mine-*.md` (phần riêng của Agy `agy/AGENTS.md` và luật chung trong `core/` thì có trong repo).

## Giới hạn đã biết

- **Tài liệu tham chiếu:** Một số skill có nhắc tới thư mục `~/.claude/knowledge/` (vd `knowledge/orca.md`: RAM, số worker, Settings Orca, cấu hình agy của máy) mà repo không đính kèm; mỗi máy tự viết.
- **Kiểm thử bridge fixtures:** Chạy fixture bridge bằng lệnh:
  ```bash
  node ~/.gemini/config/bridge-fixtures/run.cjs
  ```
  Bridge ghi dạng khoá (không ghi giá trị) của mỗi payload thật vào `~/.gemini/config/bridge-fixtures/seen-shapes.json`;
  `run.cjs` chỉ ghi `tested-versions.json` khi mọi payload thấy được từ lúc cài bản agy hiện tại có dạng mà
  `payloads.json` phát lại (exit 3: chưa thấy payload nào của bản mới).
