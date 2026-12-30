---
name: ntv-autopilot
description: "Lập plan, duyệt, chạy, giao worker, review, ship và báo cáo cho thay đổi không nhẹ: từ hai thay đổi riêng (dù chung một PR), làm gián đoạn hệ thống đang chạy, hoặc khó lùi (nâng phiên bản, migration, đổi quyền), kể cả khi user đã bảo làm. Nạp trước khi viết plan, trước thay đổi đầu tiên của việc như vậy (gồm lúc khảo sát xong và user bảo làm), trước khi giao worker Orca hay giao review, hoặc khi user gõ /ntv-autopilot. Một thay đổi nhỏ, lùi lại được bằng một bước thì làm luôn (CLAUDE.md § Lời chốt và câu hỏi); hỏi đáp chỉ đọc vẫn kiểm căn cứ và tính khả thi theo luật lõi, không cần plan."
---

# /ntv-autopilot

**Mục đích:** biến điều đã chốt thành một trang user đọc một lần, duyệt một lần, rồi agent chạy đến hết
và báo một lần (lời user 18/10: "khi tôi và claude đã chốt scope rồi … thực hiện mà không cần hỏi tôi").
**Giả định:** user duyệt qua chat; máy chỉ cần biết plan đã duyệt chưa và nó cho phép bước nào không
quay lại được. **Gỡ khi:** nền tảng có cơ chế duyệt và chạy theo plan tương đương.

## 1. Viết plan

- File: `~/.claude/plans/<slug>/<yymmdd>-<chủ-đề>.html`, `<slug>` là thư mục mở phiên với mọi ký tự ngoài
  `[A-Za-z0-9]` thành `-`. Trang ví dụ: `templates/plan.html`; đó là một ví dụ, không phải khung.
- **Phần máy đọc** (chỉ những thứ này; hook không đọc gì khác):
  - comment mở đầu file: `status: draft|approved|done`, `session: <$CLAUDE_CODE_SESSION_ID>`,
    `cwd: <thư mục>`, và khi duyệt `approved: "<lời user>" <yyyy-mm-dd HH:MM> UTC+7`;
  - bước không quay lại được hay chạm người khác: phần tử có `data-tier="C"` (thuộc tính user không thấy), chữ nêu
    từng tác động;
  - với lệnh Airflow hoặc Docker qua SSH thuộc diện `tier-c-guard`, thêm `data-command` vào chính bước C
    có nội dung hiển thị. Ghi đúng lệnh sẽ chạy (mã hoá HTML, không secret), cho xem lệnh trong phần kỹ thuật
    trước khi duyệt. Khi user hỏi xen, hook chỉ dùng ngoại lệ của plan cho đúng lệnh đó. Không thêm vào plan
    đã duyệt để vượt chặn. Nếu không thể ghi lệnh an toàn, để trống và nêu giới hạn trước khi trình.
  - force push: `data-force-push="<nhánh>"`;
  - tin sẽ gửi: `<blockquote data-send="<ID hoặc địa chỉ nhận chính xác>">` chữ nguyên văn sẽ gửi.
- **Phần user đọc**: soạn theo nội dung của việc và theo kết quả, để đọc một lần là quyết được; không
  file, lệnh, tên hàm hay chữ kỹ thuật nào ngoài phần cho agent. Có đủ các ý sau, thứ tự và hình thức tuỳ
  việc:
  - đầu trang: việc gì đổi cho ai, cách làm, chi phí, đường lui, rủi ro chính;
  - các quyết định của user lên trước, đánh số; mỗi câu là một lựa chọn thật, đề xuất trước, mỗi phương
    án có được, mất và "Chọn khi"; không có lựa chọn thật thì không thành câu hỏi;
  - điều kiện có thể đổi lựa chọn, kết quả kiểm và cách xử lý khi thiếu, ngay cạnh đề xuất. Không giấu
    điều kiện chưa rõ trong phần kỹ thuật hay coi lời duyệt là bằng chứng rằng điều kiện đã đạt.
  - các bước làm theo kết quả mỗi bước đem lại, dưới ý "khi bạn gõ chạy, các việc này sẽ diễn ra"; lời thường,
    không gắn nhãn cảnh báo hay "chạm người khác"; bước nào không lấy lại được thì nói thẳng trong câu của nó;
  - user sẽ thấy gì để biết việc chạy đúng (ảnh trang, số khớp nguồn, tin thử đã nhận) và ai xem;
  - lúc chạy, mỗi kết quả ở phần này và mỗi cách kiểm kỹ thuật ở phần cho agent ghi `→ đạt: <bằng chứng>`
    ngay tại dòng của nó (bằng chứng đúng tầng; ở phần user đọc là thứ user mở được);
  - việc user phải làm trước (đăng nhập, cấp quyền), nếu có;
  - việc user quyết không làm, kèm lời của user;
  - hình khi có thứ để thấy (storyboard, bảng dữ liệu mẫu, mockup, sơ đồ luồng);
  - cuối trang, phần cho agent, gập sẵn: thiết kế, file, lệnh, thư mục, cách kiểm kỹ thuật, thứ cần sẵn
    và kết quả kiểm hôm nay, worker và model.
- **Cơ sở thiết kế** (code, job, luồng dữ liệu): đọc tài liệu của repo, rồi pstack trong thư mục
  `node "$HOME/.claude/scripts/pstack-path.cjs"` in ra: playbook trùng loại việc (`skills/poteto-mode/playbooks/`)
  và principle có `description` khớp lựa chọn đang cân (`skills/principle-*/SKILL.md`). Phần cho agent ghi
  playbook sẽ theo và từng `principle → lựa chọn nó quyết`; không có thì ghi không. Chỉ lấy cách làm kỹ thuật:
  giao việc, model, review, PR theo skill này; trái `CLAUDE.md` hay quy định của repo thì pstack nhường. Không nạp
  `poteto-mode/SKILL.md`, không chạy `setup-pstack`. Máy chưa có pstack thì báo user, không tự cài. User chọn
  pstack làm cơ sở thiết kế vì không phải SWE; chỉ gỡ khi user nói rõ.
- Trước khi trình, rà hết đường từ bước đầu tới lúc dọn xong, như thể user vắng mặt ngay sau khi duyệt. Chỗ nào
  sẽ phải dừng để xin quyền, nhờ user thao tác hay đổi cách làm thì khảo sát luôn và ghi vào plan. Hay sót nhất:
  merge và deploy, cổng duyệt ở repo kế tiếp, token có đủ quyền không, máy sẽ chạy có kết nối được không, nguồn dự
  phòng, đường lui, dọn dẹp. Lời duyệt plan bao luôn các quyền và phương án dự phòng nêu ở phần user đọc.
- Với từng kết quả, kiểm nguồn, khả năng đáp ứng và hạn cuối. Tìm tình huống mọi dẫn chứng đều đúng mà kế hoạch vẫn
  thất bại. Kiểm ngay phần đọc được trong quyền và ngân sách.
  Thử bước chưa thể xác minh qua đọc nếu được phép, cô lập, dọn được, miễn phí và không chạm ai.
- Nếu thiếu điều kiện làm phương án bất khả thi, tìm phương án khác trước khi xin duyệt. Nếu chỉ biết lúc chạy,
  nêu tín hiệu cần kiểm, nhánh thay thế đã dự trù và điểm dừng trước tác động. Chỉ hỏi điều user phải quyết.
- Với việc khó đảo ngược hoặc tốn kém nếu làm lại, dùng một phiên độc lập trong hạn mức. Cho mục tiêu, ràng buộc
  và nguồn, chưa cho thiết kế của tác giả. Yêu cầu tìm điều kiện bị bỏ sót và thiết kế độc lập rồi đối chiếu.
  Coordinator tự kiểm bằng chứng có thể đảo quyết định, kể cả khi scout hoặc reviewer báo đạt.

## 2. Trình và duyệt

- Đưa trang ra link: hai lệnh chạy nền, `timeout` tối đa.
  `node ~/.claude/scripts/plan-server.cjs serve <plan>` (kèm cờ `rules/mine/machine.md` ghi) in ra link;
  `… wait <plan>` thoát khi user gửi, in câu trả lời: đọc xong là chạy lại `wait` ngay, kể cả khi plan đang chạy, vì user
  có thể nhắn thêm. Tắt cả hai khi plan `done`. Lệnh nền hết giờ khi đang chờ user: bật lại cả hai, link giữ nguyên; sau
  3 lần bật lại mà user vẫn im thì thôi, chờ user nhắn trong chat.
- Tin trình ngắn: link của trang, các bước `data-tier="C"` với tác động, viết như ở trang plan, câu
  hỏi đánh số. Nêu các bước này một lần, để lời duyệt bao luôn chúng, không phải để cảnh báo. User xem trên chính máy này thì mở
  trang cạnh chat một lần mỗi plan: `orca tab create --worktree path:<cwd> --url <link> --split right`; xem từ máy khác thì
  chỉ đưa link, vì tab mở từ đây bị mờ ở máy đó.
- User trả lời câu hỏi (trong chat hay từ trang): ghi vào trang, trình lại phần còn mở. Không còn câu hỏi: xin chữ
  "chạy", hay công tắc Chạy trên trang.
- `wait` in `BẬT CÔNG TẮC CHẠY`: trước khi sửa plan, gọi `AskUserQuestion` đúng một câu `Chạy plan <tên file>?`, hai lựa
  chọn `Chạy` và `Chưa`. Hook `plan-run-answer` điền lựa chọn user đã bấm; câu trả lời đó mới là lời duyệt, tin nền thì
  chưa. Hook từ chối thì làm theo câu nó dặn; câu hỏi vẫn hiện ra thì chờ user. Được `Chạy`: ghi các câu trả lời đi kèm, duyệt với
  `approved: "Chạy (công tắc trên trang)" <giờ>`, chạy luôn.
- Duyệt: lời chốt của user sau khi trang đã trình → `status: approved` và dòng `approved:`. Lời duyệt kèm
  một việc cụ thể ("thêm X rồi chạy"): ghi X vào plan rồi chạy, không trình lại; X không quay lại được
  hay có tin gửi đi thì trình bản nháp của X trước. Đổi phạm vi khác: về
  `draft`, trình lại phần đổi. Plan đã duyệt chỉ có hiệu lực trong phiên đó.

## 3. Chạy

- Kiểm lại điều kiện dễ đổi sát bước phụ thuộc. Khi thiếu, theo nhánh đã duyệt hoặc để lại bước phụ thuộc,
  tiếp tục phần độc lập. Đúng việc, đích, tác động và quyền còn hiệu lực thì làm đến hết, kể cả bước C.
  Tuân thủ xác nhận bắt buộc ở hệ đích. Bản nháp đã hiện chưa chứng minh quyền gửi.
- Phát sinh: tự xử lý trong giới hạn đã duyệt, báo một dòng. Điểm đổi phạm vi, rủi ro, chi phí,
  thứ người dùng thấy, hay cần đoán ý user → để lại, hỏi trong báo cáo (cần quyền ngoài plan thì báo ngay, xem dưới). Ghi lựa chọn ảnh hưởng kết quả vào `Quyết định thay bạn`.
- User nhắn giữa chừng: câu hỏi thì trả lời rồi chạy tiếp; tin đổi việc hay bảo dừng thì ngừng bước mới,
  đưa plan về `draft`. Duyệt tiêu chí hay trả lời bằng một số không gỡ lệnh dừng. User ngắt lượt (bấm dừng, không nhắn): hỏi lại các bước `data-tier="C"` còn
  lại một lần.
- Bước chỉ user làm được, hay cần quyền ngoài plan: báo ngay (việc gì, link), chạy tiếp phần khác.

## 4. Ai làm

- Coordinator (phiên nói chuyện với user): thiết kế, viết chữ agent nạp (`~/.claude`, repo harness, rule
  của repo), chạy mọi lệnh ghi không có cổng phía sau (Lark, n8n, DB, chạy job thật, gửi tin, publish),
  merge. Worker chỉ dựng lệnh và chạy `--dry-run`; coordinator đọc output, chạy thật, đọc lại đích.
- Đọc dò nhiều chỗ: subagent `ntv-scout`, chạy nền.
- Việc code theo thiết kế rõ, các mạch song song, việc ở repo hay máy khác: worker Orca, agent Agy (`antigravity`)
  hay Claude. Dùng loại nào: `rules/mine/machine.md`; hết hạn ghi ở đó thì thành một câu hỏi trong plan. Đã chọn Agy thì
  model cho từng vai, cùng lệnh Orca, cờ và bẫy: `~/.claude/knowledge/orca.md`.
- Spec theo `templates/spec.md`, viết có dấu (không dấu thì "dung" đọc ra dùng, đừng, đúng, dựng).
  Worktree mới chỉ thấy thứ đã push lên ref base: file coordinator soạn dở thì push trước hay đưa thẳng
  vào spec. Slug model tra `agy models` lúc giao.
- Cùng một lỗi lần thứ hai (worker lặp lỗi, builder trượt review hai vòng): không vá từng ca; tìm giả
  định các bản sửa trước cùng dựa vào, kiểm nó, sửa thiết kế.

## 5. Review và nghiệm thu

- Reviewer có context mới, không phải tác giả; chỉ nhận sản phẩm, phạm vi, nghiệm thu và câu hỏi cố
  định, không nhận lập luận của tác giả. Chữ agent nạp, luật, skill: luôn có reviewer. Logic: có
  reviewer, trừ việc nhỏ (một sửa đổi, không ở đường nhạy cảm) đã có bằng chứng đúng tầng (UI: ảnh;
  logic: test đỏ rồi xanh).
- Vòng 1 đọc cả diff, báo mọi thứ thấy. Vòng 2 (tối đa): reviewer mới, chỉ đọc bản sửa và danh sách
  finding. Coordinator quyết từng finding, kiểm từng bằng chứng có thể đổi quyết định tại nguồn; PASS chỉ là
  đầu vào. Không sửa thì ghi vào PR và báo user.
- Đường nhạy cảm (tiền, quyền, dữ liệu riêng tư, migration, tin gửi khách, dữ liệu người khác đọc): thêm
  phép so số với nguồn trên bản sao dữ liệu.
- Nghiệm thu bắt đầu từ sản phẩm, không từ báo cáo; bước kiểm chính phải đỏ được trên bản base. Cách
  kiểm theo loại sản phẩm: `ntv-test`.

## 6. Ship

- Chỉ merge khi quyền bao gồm merge và tác động sau merge. Trên đúng SHA, đọc cả diff, kiểm review,
  check của repo, test thực chạy và quy định nhánh. Head chứa base mới nhất trước lần push cuối.
  CI đang chạy thì chờ. Không có checks thì xác minh vì sao từ cấu hình và trạng thái CI, ghi bằng chứng
  kiểm thay thế nếu repo cho phép. Thiếu kiểm bắt buộc hoặc không rõ nguyên nhân thì giữ bước merge.
  SHA đổi thì kiểm lại. Phân biệt chờ CI, review, quyền hệ đích, hook hay Auto mode với chờ user quyết.
- Nhiều PR một lúc: gộp lên một nhánh tích hợp từ base mới nhất, test một lần, mở một PR từ nhánh đó để
  pipeline nhánh chính chạy một lần. PR kế chỉ merge khi pipeline nhánh chính của lần trước đã xanh.
- Sau merge: "đã deploy" chỉ khi đọc lại đích (thứ đang chạy trên production). Khi sai, theo đường lui
  đã duyệt và quy định hệ đích. Chỉ revert nếu được phép và an toàn, giữ nguyên lệnh cấm bật lại hệ cũ.

## 7. Báo cáo

- Theo kết quả (`CLAUDE.md` § Cách giao tiếp), theo thứ tự: `**Đã làm:**` (cái giờ chạy được, ai thấy gì đổi,
  bằng chứng user mở được; chi tiết kỹ thuật một dòng cuối), `**Quyết định thay bạn:**`,
  `**Đã park:**` (vì sao, cần lệnh hay quyết định gì), `**Ngoài phạm vi:**`, `**CHƯA kiểm:**`; câu hỏi
  đánh số ở cuối, đề xuất trước. Mục nào không có gì thì bỏ.
- `status: done` khi mọi bước đã chạy, mọi kết quả và mọi cách kiểm có `→ đạt:` hay `→ bạn ok:`, và không còn
  điều chưa kiểm. Lời user duyệt một việc gọi tên trong báo cáo: thêm vào plan rồi chạy, không trình lại;
  việc không nhẹ thì trình phần thêm trước.

## 8. Khi không có người (automation Orca, bot)

Phạm vi là phần tự chủ repo đích giao (`AGENTS.md`) giao với lời của automation. Không làm bước
`data-tier="C"` nào ngoài lời automation; gặp thứ ngoài phạm vi thì để lại, báo qua kênh của automation,
làm việc tiếp theo. Việc quay lại được thì làm, không hỏi. Mỗi lượt ghi lại từng quyết định: chọn gì,
vì sao, bằng chứng.
