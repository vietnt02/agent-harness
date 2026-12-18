# Build: Claude itself or Orca workers

Coordinator giữ ý của user, thiết kế, tiêu chí nghiệm thu và các cổng (merge, production). Tách việc
chỉ khi rút được thời gian (mạch song song) hay nâng chất lượng (review độc lập): giao đi tốn hơn tự làm.
Đọc kèm `lessons.md` trước manifest hay spec đầu tiên của phiên. Lệnh, cờ, hành vi theo bản Orca:
`adapters/orca.md` (guide `orca skills get orchestration` đi kèm bản Orca đang chạy và thắng về lệnh);
máy và cấu hình: `~/.claude/knowledge/orca.md`; model theo vai: § 2 **Chọn model**.

## 1. Ai làm gì

Chỉ coordinator nói chuyện với user; worker chỉ hỏi coordinator (`ask`). Một bảng quyết định, đọc từ
trên xuống, dòng đầu tiên khớp thắng:

| Việc | Ai làm |
|---|---|
| Đọc, rà, dò dữ liệu, tìm nguyên nhân gốc (ở repo nào cũng vậy) | Subagent `ntv-scout` chạy nền; subagent không bao giờ sửa |
| Review | `stages/review.md` |
| Việc ở repo có hook hay permission riêng, ở một repo thứ hai ngoài repo đích của khối, phải sống qua phiên, hay user nói "supervised" | Worker Orca |
| Nhiều mạch độc lập thiết kế đã quyết hết | Coordinator làm một mạch, worker Orca làm song song các mạch còn lại |
| Việc cơ học quét nhiều file (không phải việc nhỏ, `SKILL.md`) | Worker Orca |
| Một mạch kết thúc bằng commit hay PR | Coordinator tự làm (`stages/build-self.md`) |

"Giao worker" luôn là worker Orca, kể cả khi worker là Claude. Luôn là coordinator, không giao (danh sách này thắng bảng):
- sửa chữ agent tự nạp (`~/.claude` và repo nguồn của nó, `.claude/`, rule agent của một repo), chỉ
  trong phiên user mở cho harness hay kaizen, hoặc khối gọi tên nó; gặp lỗi harness lúc làm việc khác
  thì ghi kaizen (`ntv-kaizen`), không sửa, không PR;
- việc cần công cụ chỉ phiên này có (MCP, login);
- việc user nói rõ Claude tự làm ("tự làm", "Claude làm"); rà chỉ đọc vẫn qua subagent, review vẫn giao;
- lệnh ghi không có cổng phía sau (Lark, n8n, DB, chạy job thật, gửi tin, publish tay như Power BI):
  worker chỉ rà, dựng lệnh và chạy `--dry-run`; coordinator đọc output, chạy thật, đọc lại đích. Hook
  `dispatch-split-guard` chặn một phần (lệnh ghi Lark, n8n), không thấy SQL, curl hay lệnh kích job.

Coordinator làm gì, ngoài việc tự build:
- **Thiết kế**: hướng làm, hàm, luồng, ca biên, hành vi phải canh. **Việc khó đảo ngược** (định nghĩa
  duy nhất: schema, migration, contract công khai, dữ liệu người khác đọc): song song một thiết kế độc lập (model và số agent: bảng § 2, dòng phản biện) nhận câu của user,
  dữ kiện và ràng buộc, không nhận thiết kế của coordinator, rồi đề xuất; coordinator so các bản, ghi chỗ
  nhận và chỗ bỏ vào plan. Thiết kế độc lập giao ngay, không manifest.
- **Đối chiếu**: worker báo mâu thuẫn thì sửa đúng phần thiết kế đó, hoặc giữ kèm lý do (trái docs của
  repo thì hỏi user); nghi chỗ nào thì tự chạy **một** lệnh đọc đúng chỗ đó.
- **Câu hỏi của user về hệ thống**: trả lời từ thứ đang có, hoặc chạy **một** lệnh xác nhận một đích đã
  biết; cần hơn một lệnh hay chạm nhiều repo thì giao ngay `ntv-scout` (brief: câu hỏi, đích đã biết, trần
  chi phí nếu query tính tiền), để lần đọc chạy trong context gọn của subagent.

**Sửa trên bản sửa** (định nghĩa duy nhất): cùng một lỗi lần thứ hai (worker lặp lỗi, builder trượt
review vòng 2, hay coordinator sửa lại cùng một thiết kế) thì không vá từng ca: phân tích nguyên nhân
gốc và viết spec có `Giả định:` (`templates/spec.md`): giả định các bản sửa trước cùng dựa vào, một câu,
cùng quan sát đã kiểm nó (`principle-attack-the-premise`). Giả định sai thì sửa thiết kế, không giao vòng
vá kế; plan có câu hỏi phản biện (`stages/plan.md` bước 4). Lỗi do skill chỉ sai bước hay luật mơ hồ thì
ghi kaizen; spec thiếu thì sửa spec.

## 2. Giao việc

**Manifest — một mục của plan** (`stages/plan.md`): plan có giao worker thì chốt model, worktree ngay
trong plan; duyệt plan là duyệt manifest. Không có plan đã duyệt thì không spawn worker. Ngoại lệ, giao
ngay không plan (mọi worker chỉ đọc): reviewer do câu của user mở (đăng gì lên PR/MR vẫn hỏi riêng),
thiết kế độc lập (§ 1), và phản biện plan user chọn ở câu hỏi trước gate (`stages/plan.md` bước 4). Mỗi
worker một dòng:

    Manifest khối <X> — parallel <n>.
      Kế hoạch: <k> phase · <n> worker · w1-<việc> (<agent> <slug> <effort> · <checklist 1/2/3>): phase 1, 2 · w2-<việc> (…): phase 3
      <repo> · <worktree> · <paths> · được: rà, đối chiếu thiết kế, edit, commit, push nhánh, mở PR
      KHÔNG (worker): merge, deploy, publish, ghi prod (Lark, n8n, DB), chạy job thật, gửi tin: chỉ dry-run
      Lỗi ngoài việc được giao: `ask` coordinator ngay (không tự mở issue), làm tiếp phần không vướng

- Worker tên `w<N>-<việc>`, N theo thứ tự dispatch, không cấp lại; reviewer `w<N>-review-w<M>`.
- Mỗi phase kèm bằng chứng chưa làm, đọc từ nhánh chính và PR/MR đang mở của repo đích, không từ cột
  trạng thái của plan.
- Worker không sửa bảng trạng thái trong file plan dùng chung (các nhánh conflict khi merge);
  coordinator cập nhật sau merge.
- Đổi phase, worker hay model sau khi plan duyệt: plan về `draft`, hỏi lại. Ngoại lệ chạy luôn, báo
  trong report: giao lại theo **Chọn model** khi builder trượt (dưới).
- Manifest chỉ phủ tầng A của worker. Tầng C plan ghi tên thì coordinator chạy; ngoài plan thì park.
  Bot không người không bao giờ mở tầng C.

**Spec** gồm: câu của user; thứ coordinator đang có (link, lỗi, dữ liệu đã thấy, bản đồ của subagent:
`file:dòng`, bảng, cột); **thiết kế** của coordinator (hướng làm, hàm, luồng, ca biên, hành vi phải canh
kèm nguồn); khối `Scope:` (chép đúng dòng manifest; ngoài scope thì `ask`); mục **Nghiệm thu** (kết quả
user thấy, chuẩn đối chiếu trỏ đúng path, bằng chứng coordinator sẽ thu); các trường và các câu chèn
sẵn của `templates/spec.md`. Thêm khi áp:
- đổi logic, viết hay sửa test, chạm hệ ngoài, dữ liệu thật, lịch, quyền: trích `ntv-test` § 1–2;
- dời, tách, gộp hay bỏ phần đang chạy (cả vòng sửa): liệt kê thứ phải giữ nguyên và số nào phải khớp;
- mọi cổng "trước khi mark ready" mà `AGENTS.md`/`CLAUDE.md` của repo đòi;
- repo dùng tài khoản khác tài khoản mặc định của shell: chép lệnh kèm đúng tài khoản cho mọi `gh`,
  `glab`, `git fetch/pull/push` theo shell của máy worker (PowerShell: `$env:GH_TOKEN = …`;
  `rules/mine/identities.md`, worker không nạp file đó);
- mọi path, con số trỏ được tới nguồn đã đọc; dạng dữ liệu ở hệ ngoài đã kiểm thật bằng client của repo
  trước khi giao (không có cách thử thì hỏi user), không ghi là giả định.

**Worktree:** mỗi worker một worktree riêng theo quy ước của repo (`AGENTS.md`/`docs/`), không có thì
`--worktree new-child`; worktree `path:`, Setup Script, port dev server: `adapters/orca.md`.

**Song song**, ba ý:
1. **Mặc định**: mọi việc đủ điều kiện giao cùng lúc; mỗi track (nhóm việc chung file nguồn) một worker,
   một nhánh, dispatch ngay, không chờ cả wave. Dòng `# Track:` liệt kê việc và file để hook
   `dispatch-split-guard` nhắc khi một worker ôm việc không chung file. Không cap cố định theo số worker
   (RAM theo loại lệnh, `lessons.md`): ngừng giao thêm khi áp lực bộ nhớ ở mức 4 (cách đo:
   `~/.claude/knowledge/may-local.md`), xuống dưới thì giao tiếp. Serial chỉ khi user nói; "max N" là N
   worker còn sống (đang chạy hay đang giữ mở) cùng một lúc, tính trên mọi phiên.
2. **Thí điểm**: từ 3 track cùng một loại việc trên cùng một thư viện dùng chung (dời người gọi, chuẩn hoá
   adapter), giao trước một track (nhiều kiểu lời gọi nhất, cỡ vừa); câu hỏi của nó thành luật trong spec
   chung, chỗ thư viện thiếu sửa một lần, rồi mới giao các track còn lại. Vì: câu hỏi lặp và lần dời hai
   lượt tốn hơn thời gian chờ thí điểm.
3. **Gộp PR**: các track cùng repo của một khối việc (`stages/ship.md`), các track phụ thuộc nhau mà repo có cổng chạy toàn bộ test, hay các nhánh phải lên
   production cùng nhau, hay cùng kích hoạt một pipeline tính tiền: worker commit, coordinator gộp vào
   một nhánh tích hợp và mở một PR, để pipeline chạy một lần. Gộp nhánh, không gộp worker; không
   `--no-verify`.

**Chọn model** (user chốt; chỗ duy nhất nói model nào làm gì). Gói Google
của tài khoản agy đang dùng: `~/.claude/knowledge/orca.md` § Antigravity.

| Việc | Google Ultra | Google Pro |
|---|---|---|
| Builder theo spec có bước rõ (3 câu checklist dưới đều "không") | `gemini-4-hydrogen` | `gemini-4-hydrogen` |
| Builder khi checklist có câu "có" | `gemini-4-neon` | `gemini-4-hydrogen`; review theo đường nhạy cảm (`stages/review.md`) |
| Review code (`stages/review.md`) | `gemini-4-hydrogen`; đường nhạy cảm `gemini-4-neon` | `gemini-4-hydrogen` |
| Phản biện thiết kế, nội dung | `gemini-4-carbon` và `gemini-4-hydrogen` song song, mỗi model context mới; coordinator so chỗ trùng, chỗ khác | `gemini-4-hydrogen` |
| Nghiệm thu media theo spec hay checklist | `gemini-4-hydrogen` | `gemini-4-hydrogen` |
| Nghiệm thu media phải xét cả có hợp lý không (research, suy luận) | `gemini-4-carbon` | `gemini-4-hydrogen` |

- Checklist builder, mỗi câu áp cho cả vòng sửa của việc đó; dòng manifest ghi câu trả lời
  (`w5-sync (agy gemini-4-neon high · 1 có, 2 không, 3 có)`):
  1. Code ghi vào nơi chạy lại từ nguồn không dựng lại được, hay đè thứ người sửa tay? (Lark Base, API có
     ghi, DB của app, gửi tin: có; dbt `table`/`view`: không, nhưng vẫn qua reviewer và so số.)
  2. Code giữ trạng thái giữa các lần chạy? (watermark, cursor, sổ đã xử lý, dbt `incremental`/`snapshot`: có.)
  3. Code có logic thử lại hay chạy tiếp (retry, resume) một lệnh ghi?
- Vì sao: Neon tự chủ ở việc không dựng lại được; Hydrogen nhanh, bám spec có bước rõ; Carbon (đắt,
  chậm) thấy lỗ hổng model khác bỏ qua: phản biện, không làm builder. Effort `high` ở mọi vai. Vòng sửa không hạ model của builder gốc.
- Claude (worker, `kongming`, subagent ngoài `ntv-scout`) hay Codex làm builder chỉ khi user yêu cầu;
  lựa chọn đó giữ tới hết khối, kể cả khi builder trượt hai vòng (khi đó park track, report). Chữ agent
  tự nạp: coordinator tự làm (§ 1). Model context ngắn (catalog của agent): task dài chia nhỏ, mỗi task
  một worker, commit, push mỗi nhóm ≤ 30 phút. Dòng terra (`gpt-6.1-terra`): chỉ review khi chọn Codex;
  dòng luna, sol (mọi bản) chỉ khi user gọi tên. `gemini-4-argon`: Coordinator khi user mở `agy`;
  worker, reviewer chỉ khi user chỉ định.
- Trước mỗi lần giao (trừ `ntv-scout`) đọc quota model định dùng (lệnh: knowledge), ghi ở `Cần sẵn:`
  (sau duyệt: report). Hết quota thì hỏi user, không tự đổi sang model khác; không đọc được thì giao.
- **Builder trượt review hai vòng** trên cùng một thiết kế đã duyệt (§ 1, Sửa trên bản sửa): Hydrogen →
  coordinator xem lại spec: giữ thiết kế thì giao Neon ngay; đổi thiết kế thì plan về `draft`, Neon chỉ
  sau khi user duyệt lại plan. Neon trượt, hay gói Pro (không có Neon) → park track, report kèm findings
  hai vòng và đề xuất của coordinator.
- Agent: `antigravity` cho Gemini, `codex` cho GPT; slug, cách truyền: `adapters/orca.md`, `adapters/antigravity.md`.

## 3. Trong lúc chạy

- **Giao xong thì kết thúc lượt; Orca đánh thức** khi worker `worker_done`, hỏi, hay dừng không báo
  (`escalation`). Không chạy vòng poll hay script nào đọc `check`. Mỗi lần được đánh thức: chạy đúng lệnh
  `check` của lời nhắc, xử lý mọi tin; không cần user thì lượt chỉ có đề mục `#` và một dòng. Theo dõi
  treo: lệnh `watch-worker.cjs` mà receipt của `worker-start` in sẵn, chạy nền (Orca không đánh thức khi
  worker lặp lỗi API hay đứng im).
- **Hỏi user giữa khối**: `stages/plan.md` § Run.
- **Trả lời `ask` ngay.** Hành vi hệ ngoài mà knowledge, docs nhà cung cấp, code lệch nhau: kiểm thật
  trước, không kiểm được thì hỏi user; kết quả vào knowledge của hệ đó kèm ngày khi plan có bước đó, không
  thì thành một câu hỏi cuối report. Worker thiếu quyền hay
  credential: trả lời bằng đường đã ghi trong `AGENTS.md`/`docs/` của repo, không chạy hộ (lệnh ghi
  production vẫn là việc của coordinator). Worker báo lỗi ngoài việc: chặn việc thì chỉ cách gỡ; ở repo
  khác hay cần người khác quyết thì thành dòng `Ngoài phạm vi:`; còn lại sửa trong khối.
- **Session worker là tài sản** (~30–60k token nạp). Việc kế tiếp cần đúng context của worker đó và tới
  trong TTL cache (Codex 30 phút, Claude 1 giờ) thì giao cho chính nó; builder sắp được review thì
  `worker-keep-open` ngay khi nhận `worker_done` (cách giao: `adapters/orca.md`). Việc kế tiếp xét lại
  **Chọn model** như lần giao mới: khác loại task hay vượt mức context thì worker mới. Không có việc kế
  tiếp đã biết thì release; đừng release rồi spawn lại cho đúng việc đó.
- **Worker im lâu:** đọc `node ~/.claude/scripts/worker-stall.cjs --dispatch <id>` hai lần cách nhau vài
  phút trước khi kết luận. Im lặng, timeout hay `unverifiable` không bao giờ đủ để tự dừng, bỏ hay chạy
  lại worker; worker còn sống thì nó vẫn là người sửa duy nhất của worktree.
