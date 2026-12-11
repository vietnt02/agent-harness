# Build: Claude itself or Orca workers

Coordinator giữ ý của user, thiết kế, tiêu chí nghiệm thu và các cổng (merge, production). Nó tự làm
việc một mạch còn cần phán đoán về ý user; worker làm các mạch song song mà thiết kế đã quyết hết và
việc cơ học; subagent đọc rà; review do agent độc lập làm (`CLAUDE.md` § Delegation). Tách việc để rút
thời gian (mạch song song), nâng chất lượng (review độc lập) hay giảm token Claude (builder và reviewer
không phải Claude).

- **Protocol:** file này. Đọc kèm `lessons.md` trước manifest hay spec đầu tiên của phiên:
  luật sinh từ chỗ đã hỏng, mỗi luật kèm cơ chế của nó.
- **Lệnh, cờ, hành vi theo bản Orca:** `adapters/orca.md`; lệnh và cờ đầy đủ: `orca <lệnh> --help`;
  quy trình giám sát, nhắn tin, gỡ lỗi: `orca skills get orchestration` (gặp cổng nó nêu thì
  `--reference references/<file>.md`). Guide đi kèm đúng bản Orca đang chạy và thắng mọi câu về lệnh ở
  đây.
- **Máy và cấu hình đang dùng** (máy, Settings của Orca, Setup Script, agy, host Orca khác):
  `~/.claude/knowledge/orca.md`.
- **Từng dòng model:** `adapters/models/<dòng>.md`; agy: `adapters/antigravity.md`.

## 1. Phân vai

Chỉ coordinator nói chuyện với user; worker chỉ hỏi coordinator (`ask`).

| Loại việc | Ai làm | Ai review |
|---|---|---|
| Một mạch, còn cần phán đoán về ý user | Coordinator (§ 7) | Agent độc lập (`stages/review.md`) |
| Nhiều mạch độc lập | Coordinator làm mạch còn cần phán đoán; worker làm song song các mạch thiết kế đã quyết hết | Agent độc lập, không phải tác giả |
| Việc cơ học (sweep nhiều file) trừ việc nhỏ | Worker | Agent độc lập |
| Đọc, rà nhiều nơi | Subagent `ntv-scout` chạy nền | — |

Luôn là coordinator: sửa chữ Claude Code tự nạp (`~/.claude` và repo nguồn của nó, `.claude/`, rule agent
của một repo; code harness giao worker), chỉ trong phiên user mở cho harness/kaizen hoặc khối gọi tên nó (gặp lỗi harness lúc làm
việc khác → ghi kaizen, `ntv-kaizen`: không sửa, không PR, không hỏi mở); việc cần công cụ chỉ phiên này
có (MCP, login); việc user chỉ đích danh Claude ("tự làm" hay lời cùng nghĩa: Claude tự viết trong phiên;
rà chỉ đọc vẫn qua subagent, review vẫn giao theo `stages/review.md`); việc nhỏ (`SKILL.md`); ghi không có cổng phía sau (Lark, n8n, DB, chạy job
thật, gửi tin, publish tay như Power BI): worker chỉ rà, dựng lệnh và chạy `--dry-run`, coordinator đọc
output đó, chạy thật, đọc lại đích (hook `dispatch-split-guard` chặn spec hay tin giao worker một lệnh
ghi Lark/n8n; nó không thấy SQL, curl hay lệnh kích job).

| Chặng | Coordinator | Worker |
|---|---|---|
| 1. Nhận việc | Hiểu ý user, chốt phạm vi và tiêu chí nghiệm thu (thứ user sẽ thấy) trong plan (`stages/plan.md`) trước khi làm; tiêu chí kỹ thuật của issue: `stages/plan.md` bước 3, Open questions. Ý chưa rõ thì hỏi user. | — |
| 2. Rà, thiết kế | Đích chưa rõ thì giao subagent rà (dưới); bản đồ nó trả về đi vào thiết kế. Coordinator thiết kế: hướng làm, hàm, luồng, ca biên, hành vi phải canh. Việc khó đảo ngược (schema, migration, contract công khai, dữ liệu người khác đọc): song song, một agent context mới (model theo `stages/review.md`) nhận câu của user, dữ kiện và ràng buộc, không nhận thiết kế của coordinator, rồi đề xuất; coordinator so hai bản, ghi chỗ nhận, chỗ bỏ vào plan. | — |
| 3. Giao | Manifest là một mục của plan (`stages/plan.md`); plan duyệt xong mới viết spec (§ 2), spawn. | — |
| 4. Đối chiếu | Trả lời mâu thuẫn worker báo: sửa đúng phần thiết kế đó, hay giữ kèm lý do (trái docs của repo: hỏi user); nghi chỗ nào thì tự chạy **một** lệnh đọc đúng chỗ đó. Lựa chọn đổi thứ user hay người dùng thấy mà plan chưa ghi → park, hỏi gộp sau lượt (`stages/report.md`). | Làm theo yêu cầu "trước khi sửa" của spec (§ 2); `worker_done` ghi `Mâu thuẫn:` (`templates/spec.md`). Không lập kế hoạch lại. |
| 5. Làm | Trả lời `ask` nhanh. | Code, test, commit, push nhánh, mở PR/MR. Lệnh ghi production chỉ dựng lệnh và chạy `--dry-run`, báo output. |
| 6. Review | Giao review độc lập (`stages/review.md`); quyết từng finding. | Reviewer tìm lỗi, dán bằng chứng; người làm sửa theo finding đã quyết. |
| 7. Cổng, chạy thật | Theo dõi CI. Đọc toàn bộ diff tới đúng SHA sẽ merge, chạy check của repo trên SHA đó, merge. Tự chạy lệnh ghi production thật, đọc lại đích. Sau deploy đọc thứ đang chạy trên production. | — |
| 8. Báo cáo | Báo user đã kiểm gì, chưa kiểm gì, một lần cho cả khối (§ 3); worker đã release thì gỡ worktree (`adapters/orca.md`). | `worker_done`: đã kiểm gì, chưa kiểm gì. |

**Câu hỏi của user về hệ thống** ("bảng này đã có bên PG chưa", "còn job nào chạy không"):
coordinator trả lời từ thứ đang có, hoặc chạy **một** lệnh xác nhận một đích đã biết (một file, một
trạng thái). Cần hơn một lệnh, hay chạm nhiều repo → giao ngay subagent rà `ntv-scout` chạy nền
(không cần manifest: câu hỏi đã mở khối cho nó, `CLAUDE.md` § Delegation): brief nêu câu hỏi, đích
đã biết, trần chi phí nếu có query tính tiền. Đây là cách `CLAUDE.md` § Verification ("read for it") áp ở vai coordinator: lần đọc vẫn chạy, nhưng trong context gọn của subagent, không
trong context lớn của coordinator.

**Worker lặp lại cùng một lỗi:** không vá từng ca. Coordinator yêu cầu worker phân tích nguyên nhân
gốc (cơ chế sinh ra cả lớp lỗi) và xem lại phần thiết kế liên quan; hết vòng mà vẫn sai → đổi worker;
model theo **Chọn model** (§ 2). Từ vòng sửa thứ hai, spec có `Giả định:` (`templates/spec.md`):
giả định mà các bản sửa trước cùng dựa vào, viết thành một câu, và quan sát đã kiểm nó
(`principle-attack-the-premise`); giả định sai thì sửa thiết kế, không giao vòng vá kế. Lỗi do skill
chỉ sai bước hoặc luật mơ hồ thì ghi kaizen (`ntv-kaizen`); spec thiếu thì sửa spec.

## 2. Giao việc

**Orca hay subagent native:** việc chỉ đọc (rà, dò dữ liệu, tìm nguyên nhân gốc), ở repo nào cũng
vậy → subagent `ntv-scout` chạy nền. Việc còn lại kết thúc bằng commit/PR, chạm repo khác, phải sống
qua phiên, hay user nói "supervised" → worker Orca. Subagent chỉ đọc, không bao giờ sửa: "giao worker" là
worker Orca, kể cả khi worker là Claude. Lệnh shell ở máy ghép cặp: chạy `node ~/.claude/scripts/paired-exec.cjs --environment <tên> --worktree path:<dir> --command "<lệnh>"` (đủ output), không giao worker. Orca không chạy (`orca status --json`) mà việc cần Orca → báo user, không tự làm thay.

**Manifest — một mục của plan (`stages/plan.md`)** (`CLAUDE.md` § Mutation gate): plan có giao
worker thì chốt model, worktree ngay trong plan; duyệt plan là duyệt manifest, không hỏi lại.
Không có plan đã duyệt thì không spawn worker; manifest trích plan, không thay plan. Ngoại lệ: reviewer chỉ đọc do câu của user mở (review PR/MR của bất kỳ ai) giao ngay, không plan, không manifest; đăng gì lên PR/MR vẫn hỏi riêng. Agent thiết kế độc lập của chặng 2 cũng giao ngay, không manifest: nó chỉ đọc và đề xuất. Mỗi worker
một dòng:

    Manifest khối <X> — parallel <n>.
      Kế hoạch: <k> phase · <n> worker · w1-<việc> (<agent> <slug> <effort> · <checklist 1/2/3>): phase 1, 2 · w2-<việc> (…): phase 3
      <repo> · <worktree> · <paths> · được: rà, đối chiếu thiết kế, edit, commit, push nhánh, mở PR
      KHÔNG (worker): merge, deploy, publish, ghi prod (Lark, n8n, DB), chạy job thật, gửi tin: chỉ dry-run
      Lỗi ngoài việc được giao: `ask` coordinator ngay (không tự mở issue), làm tiếp phần không vướng

- Mỗi phase kèm bằng chứng chưa làm, đọc từ nhánh chính và PR/MR đang mở của repo đích, không từ
  cột trạng thái của plan. Worker không sửa bảng trạng thái trong file plan dùng chung (các nhánh
  conflict khi merge); coordinator cập nhật sau merge.
- Worker tên `w<N>-<việc>`, N theo thứ tự dispatch, không cấp lại; dùng cho mọi báo cáo (cờ:
  `adapters/orca.md`). Reviewer là một dòng `w<N>-review-w<M>`.
- Đổi phase, worker hay model sau khi plan duyệt → plan về `draft`, hỏi lại, không báo sau;
  ngoại lệ chạy luôn, báo trong report: giao lại neon theo **Chọn model** (dưới); đổi reviewer
  theo quota (`stages/review.md`).
- Manifest chỉ phủ tầng A của worker. Tầng C plan ghi tên thì coordinator chạy theo plan; tầng C
  ngoài plan thì park (`CLAUDE.md` § Irreversible actions). Bot không người không bao giờ mở tầng C.

**Spec** gồm: câu của user; những gì coordinator đang có (link, lỗi, dữ liệu đã thấy, bản đồ của
subagent rà: `file:dòng`, bảng, cột); **thiết kế** của coordinator (hướng làm, hàm, luồng, ca biên,
hành vi phải canh kèm nguồn; người viết chọn test theo docs của repo); khối `Scope:` (chép đúng dòng manifest của worker đó; ngoài scope thì `ask`);
mục **Nghiệm thu** (kết quả user thấy, chuẩn đối chiếu trỏ đúng path, bằng chứng coordinator sẽ thu);
các trường của `templates/spec.md`; và yêu cầu:

- trước khi sửa: đọc đúng chỗ thiết kế nêu và docs của repo spec ghi, query dữ liệu thật trên toàn bộ
  dữ liệu khi thiết kế dựa vào dữ liệu; chỗ code, dữ liệu hay quy chuẩn của repo (`AGENTS.md`, `docs/`)
  mâu thuẫn thiết kế thì gửi qua `ask` (output thô, `file:dòng`) và chờ trả lời, không mâu thuẫn thì làm
  luôn; làm đúng thiết kế, không lập kế hoạch lại;
- kiểm hộp thư giữa lượt: chạy `orca orchestration check --peek` trước mỗi commit, trước một lệnh
  dài, và sau khoảng mỗi 10 lệnh; có tin mới của coordinator thì làm theo tin đó trước, tin đã làm
  theo thì bỏ qua khi thấy lại (`--peek` không đánh dấu đã đọc; worker Chat có nhận tin `send` giữa
  lượt hay không tuỳ bản Orca, xem `adapters/orca.md`); worker Codex không có bước này: sandbox của nó
  chặn Orca CLI (`runtime_access_denied`), nên đổi hướng giữa lượt là `worker-stop` rồi giao lại;
- lệnh nặng (build, test, typecheck, cài deps) chạy qua `node ~/.claude/scripts/heavy.cjs --
  <lệnh>` (npm, pnpm, yarn chạy như viết trên mọi hệ; lệnh ghép hay có biến môi trường: `-- sh -c
  '<lệnh>'`, cả trong Git Bash trên Windows; từ PowerShell `-- cmd /c "<lệnh>"`), chạy nền khi có thể phải
  chờ slot, để các worker chờ lượt thay
  vì build cùng lúc; dev server và lệnh watch không qua slot (`lessons.md`);
- chép mọi cổng "trước khi mark ready" mà `AGENTS.md`/`CLAUDE.md` của repo đòi;
- mọi path, con số trỏ được tới nguồn đã đọc; dạng dữ liệu code đọc hay ghi ở hệ ngoài đã kiểm thật
  bằng client của repo, theo cách thử của hệ đó, trước khi giao (không có cách thử thì hỏi user), không ghi nó là giả định; fixture không chứa đường dẫn máy, stack trace hay thời điểm chạy;
- task viết/sửa test, đổi logic, hay chạm hệ thống ngoài, dữ liệu thật, lịch, quyền: trích `ntv-test`
  § 1–2; worker chứng minh test mới đỏ trên code chưa sửa, chạy lệnh test chọn theo thay đổi của repo một lần, kiểm thực tế, PR ghi lệnh và output thô; coordinator soát ở bước 7 bảng § 1.
  Test chặn mặc định side effect ra ngoài (thông báo OS, gửi tin, ghi API); lượt kiểm thật chạy
  trên bản sao state, không bao giờ trên state bản live đọc (`ntv-test` § 2);
- việc dời, tách, gộp hay bỏ phần đang chạy, cả vòng sửa của nó: liệt kê thứ phải giữ nguyên (bộ lọc,
  link, trạng thái) và số nào phải khớp;
- báo cáo nói đã kiểm gì, bằng cách nào, và chưa kiểm gì, vì sao; `worker_done` nhiều dòng hay có
  output thô: ghi ra file ngoài repo rồi gửi bằng `--body-file <file>` (không ghi được file thì
  `--body-file -` qua stdin), không bằng `--body` (shell tách backtick, ngoặc, dấu nháy thành đối số và tin
  không đi); `ask` chỉ nhận `--question`: một dòng, chi tiết và output thô để trong file, câu hỏi ghi đường dẫn;
- repo dùng tài khoản khác tài khoản mặc định của shell (`rules/mine/identities.md`, worker không nạp file
  đó): chép lệnh kèm đúng tài khoản cho mọi `gh`, `glab`, `git fetch/pull/push`, theo shell của máy worker
  (PowerShell: `$env:GH_TOKEN = …`); fetch lỗi thì báo, không đọc tiếp ref cũ trên đĩa;
- các câu trong mục "Phải nói rõ trong spec" của file model đang dùng;
- worker mở trình duyệt: câu tắt tiếng sau mỗi lần tải trang (`~/.claude/knowledge/browser-debug.md`);
- spec viết tiếng Việt có dấu (`lessons.md`).

**Worktree:** mỗi worker một worktree riêng, theo quy ước worktree của repo (`AGENTS.md`/`docs/`),
không có thì `--worktree new-child`; worktree `path:`, Setup Script, port dev server:
`adapters/orca.md`.

**Song song:** mọi việc đủ điều kiện giao cùng lúc: mỗi track — nhóm việc chung file nguồn — một
worker, một nhánh, dispatch ngay, không chờ cả wave. Ngoại lệ: từ 3 track cùng một loại việc trên cùng
một thư viện dùng chung (dời người gọi, chuẩn hoá adapter) → giao trước một track thí điểm (track có
nhiều kiểu lời gọi nhất, cỡ vừa); câu hỏi nó gửi thành luật trong spec chung, chỗ thư viện còn thiếu
sửa một lần ngay sau thí điểm, rồi mới giao các track còn lại (các câu hỏi lặp và lần dời hai lượt tốn
hơn thời gian chờ thí điểm). Không cap cố định theo số worker: RAM phụ thuộc
loại lệnh worker chạy hơn số worker (`lessons.md`); đỉnh RAM của lệnh nặng do slot của
`heavy.cjs` chặn (spec, trên). Chỉ ngừng giao thêm khi áp lực bộ nhớ ở mức 4
(`sysctl -n kern.memorystatus_vm_pressure_level`; Windows không có mức áp lực: RAM còn dùng được
`(Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory).AvailableMBytes` (tính cả standby) dưới 5% tổng
(`(Get-CimInstance Win32_OperatingSystem).TotalVisibleMemorySize`, KB) coi như mức 4), xuống dưới thì
giao tiếp. Serial chỉ khi user nói; "max N" user nói là N worker sống cùng lúc xuyên phiên. Dòng `# Track:` liệt kê việc và file giúp hook
`dispatch-split-guard` nhắc khi một worker ôm các việc không chung file. Các track phụ thuộc nhau mà repo có cổng chạy toàn bộ
test: worker commit local, coordinator gộp vào nhánh tích hợp, mở PR từ đó. Không `--no-verify`. Các nhánh phải
lên production cùng nhau, hoặc cùng kích hoạt một pipeline deploy/publish tính tiền, cũng gộp như
vậy thành một PR/MR để pipeline chạy một lần: gộp nhánh, không gộp worker — các worker vẫn chạy song song.

**Chọn model** (user chốt; mỗi dòng một file trong `adapters/models/`):

- Builder là Gemini qua Antigravity (mọi model Gemini trên `agy` chung một quota: hết thì không đổi sang
  Gemini khác); Claude (worker, kongming, subagent ngoài `ntv-scout`) hay codex chỉ khi user yêu cầu, hết khối
  đó, hay cho chữ Claude Code tự nạp. Reviewer: `stages/review.md`.
- Trước mỗi lần giao (trừ `ntv-scout`) đọc quota model định dùng, ghi ở Prerequisites (sau duyệt: report); hết → hỏi user.
- **Builder** mặc định `agy gemini-4-hydrogen high`: spec đủ hợp đồng đầu ra, thiết kế tới `file:dòng`
  và hành vi phải canh (`stages/plan.md`) thì đầu vào đã đủ. `agy gemini-4-neon high` chỉ khi spec trả lời
  "có" ít nhất một câu, cả vòng sửa của việc đó:
  1. Code ghi vào nơi mà chạy lại từ nguồn không dựng lại được, hay đè thứ người sửa tay? (Lark Base,
     API có ghi, DB của app, gửi tin: có; dbt `table`/`view`: không, nhưng vẫn qua reviewer và so số, `stages/review.md`.)
  2. Code giữ trạng thái giữa các lần chạy? (watermark, cursor, sổ đã xử lý, dbt
     `incremental`/`snapshot`: có.)
  3. Code có logic thử lại hay chạy tiếp (retry, resume) một lệnh ghi?
  Dòng manifest ghi câu trả lời từng câu (`w5-sync (agy gemini-4-neon high · 1 có, 2 không, 3 có)`).
  Vòng sửa không hạ model của builder gốc.
- **Builder trượt review hai vòng** trên cùng một thiết kế đã duyệt: hydrogen → coordinator xem lại spec: giữ thiết kế thì giao neon ngay; đổi thiết kế thì plan về `draft`, neon chỉ sau gate mới; neon →
  park track, Report kèm findings hai vòng và đề xuất của coordinator (thường là sửa thiết kế hay
  spec). Carbon, argon làm builder hay reviewer chỉ khi user chỉ định.
- Không giao task dài cho model context ngắn (frontmatter `adapters/models/`): chia task nhỏ, mỗi task
  một worker mới, commit + push mỗi nhóm việc ≤ 30 phút. `gpt-luna` không dùng ở vai nào.
- Truyền model, slug và effort: `adapters/orca.md`.

## 3. Trong lúc chạy

- **Giao xong thì kết thúc lượt; Orca đánh thức** khi worker `worker_done`, hỏi, hay dừng không báo
  (`escalation`). Không chạy vòng poll hay script nào đọc `check` (`adapters/orca.md`). Mỗi lần được
  đánh thức: chạy đúng lệnh `check` của lời nhắc, xử lý mọi tin; không cần user thì lượt chỉ có đề mục `#` + một dòng,
  kết quả vào báo cáo cuối khối. Báo và hỏi user một
  lần cho cả khối (một AskUserQuestion, mỗi bản nháp trong mô tả của lựa chọn gửi nó), khi không còn worker hay bước nào của khối
  chạy được mà thiếu câu trả lời; mục gấp hay quyết định nghiệp vụ giữa khối cũng chờ tới lúc đó,
  vì ask đang mở làm cả phiên đứng. Riêng việc theo dõi treo:
  `watch.sh` với `~/.claude/scripts/worker-stall.cjs` (receipt của `worker-start` in sẵn lệnh; nó không
  đọc `check`), vì worker lặp lỗi API hay đứng im thì Orca không đánh thức.
- **Trả lời `ask` ngay.** Hỏi về hành vi hệ ngoài mà knowledge, docs nhà cung cấp, code lệch nhau: điểm
  mù, kiểm thật hay hỏi user; kết quả vào knowledge của hệ đó kèm ngày (plan có, hay `Ngoài phạm vi:`). Worker hỏi vì thiếu quyền hay credential → trả lời bằng đường đã ghi trong
  `AGENTS.md`/`docs/` của repo, không chạy hộ. Ngoại lệ: lệnh ghi production là việc của coordinator.
  Worker báo lỗi ngoài việc → chặn việc thì chỉ cách gỡ; ở repo khác hay cần người khác quyết: dòng
  `Ngoài phạm vi:`, còn lại sửa trong khối.
- **Session worker là tài sản** (~30–60k token nạp). Việc kế tiếp cụ thể cần đúng context của worker
  đó và tới trong TTL cache (codex 30 phút, Claude 1 giờ) → giao tiếp cho chính worker đó; builder của
  việc sẽ qua review luôn có việc kế tiếp (vòng sửa) → `worker-keep-open` ngay khi nhận `worker_done`
  (reviewer thì không: vòng 2 là reviewer mới, `stages/review.md`), cách giao
  theo trạng thái của nó ở `adapters/orca.md`. Việc định giao tiếp như vậy phải xét lại **Chọn
  model** (§ 2) như một lần giao mới: khác loại task, hoặc làm task vượt mức § 2 cho model context
  ngắn → worker mới (ngoài manifest đã duyệt thì hỏi lại, § 2). Đừng để worker release rồi vài phút sau
  spawn lại; cũng đừng giữ "phòng khi cần".
- **Worker im lâu:** đọc `worker-read --source transcript` hai lần cách nhau vài phút trước khi kết
  luận. Im lặng, timeout hay `unverifiable` không bao giờ đủ để tự dừng, bỏ hay chạy lại worker
  (guide). Worker còn sống thì nó vẫn là người sửa duy nhất của worktree.

## 7. Claude tự làm: ghi chú của Viet

The craft (a minimal change, no unasked features, a test before the fix) is Claude's own; these are
the notes it cannot know alone.

### Production writes

- A write with no gate after it (Lark, n8n or a DB, a real job run, a send, a hand publish such as
  Power BI) is Claude's to run (§ 1). Before it, `git grep` the field or table across
  every repo that reads it: the ask names each reader (workflow, its schedule, the source it
  compares) with one consequence line; a reader comparing against a mirror that syncs later is
  paused, or both sides are written together.
- A write whose result you cannot see (an odd redirect, a timeout, no confirmation page) counts as
  written: read the target (the order list, the record) before any second attempt, with the same input or
  another. No access to read it → stop the whole series and ask who has it. A script that writes one item
  after another reports done, failed or unknown, and stops at unknown.

### This machine

- A server or watcher you start: reuse or stop the one holding its port, never take another
  port. One started to check stops once checked, before the turn ends, and whatever it replaced
  runs again; kept only when Viet asked. Any other stops before its worktree or session ends.
- A test run of a local app still runs on Viet's machine: it never triggers (click or API call) an
  action that reaches the OS (`open`, Finder, a browser launch) unless the app stubs it on that run.
- A heavy command (a build, a full test suite, a typecheck, a dependency install) goes through
  `node ~/.claude/scripts/heavy.cjs -- <command>`, in the background since it may wait for a slot longer
  than a foreground call lives, so it takes turns with the workers' (§ 2).
- Unmerged code runs only where the repo's docs allow (a local runner, a test deploy); never
  hand-copied to a server.

### Verify (`CLAUDE.md` § Verification and claims holds the core)

- Writing, changing or deleting tests, reviewing a diff's tests, or finishing a change that alters
  logic or touches an external system, real data, a schedule or permissions: `ntv-test` first.
- A layout or document → render every page, including pages the change can spread to; Power BI →
  PBIR/TMDL only; a sweep ("rename every X to Y", "remove all Z") → a script scan of the result, done
  only at zero hits or a stated reason for each hit left; a migration (data, OS, folder to a new
  place) → a machine diff of the whole target against the source, metadata included (mode, owner,
  group: `rsync -aHAXn -i`), then a functional test as a non-root user, never a list of points you
  thought of.
- Before "done", name where Viet will see the change and look exactly there. A ratio names its
  denominator, exclusions and every miss by identifier.
- Someone's bug fix: reproduce the bug first with a free read on the runtime the PR/MR blames (a log,
  a run's output, whether a setting is set there, never a secret's value); the diagnosis is right
  only then, else report it as `chẩn đoán CHƯA kiểm`, whatever the fix's own tests say.
- A production bug fix whose root cause is proven ships, in the same PR/MR, a machine check that
  fails if that cause returns (a build guard, a test on that path); without it, it does not merge. A
  root cause not yet proven is reported `CHƯA kiểm`, and the change never merges described as the fix.

### Waiting

- A check needing a state that has not arrived: create it on the test surface (a dev-DB
  timestamp, a `probe-*` row deleted in-turn), or run the job by hand on a copy of its schedule
  config and of every state it reads (`ntv-test` § 2). Never wait on a scheduled run over 5 minutes
  away: trigger it, unless timing itself is under test.
- A run you wait on goes through `~/.claude/scripts/watch.sh` (`--help`): `--once`, then the
  background loop; its CMD reads the run that produces the result, not only the target.
- Before "can't", name which rule forbids it and who could do it instead, and ask that person in the
  same turn.
