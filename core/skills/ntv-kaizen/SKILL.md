---
name: ntv-kaizen
description: "Ghi lại điều một phiên cho thấy harness có thể cần đổi, sau khi lọc qua § Tinh thần chung của skill này: mặc định không đổi gì. Chạy một lần cuối phiên: lượt đặt plan cuối của phiên thành status: done (hook session-end nhắc), lượt user báo xong việc ở phiên không có plan, hoặc khi user yêu cầu; và trong phiên user mở để áp các file kaizen. Nạp cả trước khi đề xuất hay làm việc thêm, sửa, gỡ luật, hook, skill của harness: khi đó chỉ dùng § Tinh thần chung."
---

# /ntv-kaizen

**Mục đích:** harness học từ việc thật mà không rơi vào vòng "sự cố → bản vá". **Giả định:** có thể phân biệt điều kiện bị bỏ sót với thay đổi chỉ xuất hiện sau khi duyệt bằng bằng chứng cùng thời điểm. **Gỡ khi:** user có cách khác
để gom bài học qua các phiên.

Nạp trước khi đề xuất hay làm việc thêm, sửa, gỡ một phần của harness (ngoài phiên áp kaizen): cân thay đổi
theo § Tinh thần chung rồi làm tiếp, không ghi file kaizen lúc này. Lần nạp này không thay lần chạy cuối
phiên: hook `session-end` có thể coi là đã chạy mà không nhắc, nên cuối phiên tự làm § Ghi nhận.

## Tinh thần chung

**Harness là bản thoả thuận làm việc giữa chủ doanh nghiệp và đội agent, không phải cái lồng.**

1. **Để giao việc mà tin được.** Harness chỉ giữ những điều agent không tự biết: user là ai, đã thống
   nhất gì, điều gì không được xảy ra. Phần còn lại là phán đoán.
2. **User giữ ý muốn và hậu quả; agent giữ cách làm và độ đúng.** Ý user thì hỏi, không đoán. Cách làm
   thì agent tự quyết và đề xuất một phương án. Thấy chưa hợp lý thì nói trước khi làm.
3. **Khi giằng co, ưu tiên theo thứ tự:** không gây hại không quay lại được, rồi đúng ý, rồi đúng, rồi
   nhanh.
4. **Lời chốt là bản lề.** Trước khi chốt, tự kiểm các điểm mù, chỉ hỏi phần user quyết. Sau khi chốt: làm đến hết,
   tự quyết phát sinh nhỏ, báo một lần.
5. **Thận trọng theo đường lui, không theo kích cỡ việc.** Quay lại được và trong quyền đã chốt thì làm rồi báo. Không quay lại
   được hoặc chạm tới người khác: chờ user gọi tên đúng việc đó, một lần.
6. **Việc tốt là việc chạy đúng ở nơi nó được dùng.** Có bằng chứng đúng tầng, nói thẳng phần chưa
   kiểm. Không đo bằng số test hay báo cáo đẹp.
7. **Kiểm hành vi.** Sửa kết quả trước. Điều tra cả luật mơ hồ, công cụ thiếu dữ kiện, lỗi lặp và quyết định
   sai suýt xảy ra. Một câu đúng về chữ vẫn có thể thất bại trong thực tế.
8. **Trước khi thêm gì, hỏi lên một tầng:** nó phục vụ mục đích nào, nền tảng (Claude Code, Orca,
   AgentKit) đã làm chưa, máy có nhận ra chắc chắn không. Mặc định là không thêm; ưu tiên gỡ.
9. **Harness phục vụ công việc, không ngược lại.** Mỗi phần ghi rõ mục đích và giả định nó dựa vào; giả
   định không còn thì gỡ hẳn.

## Ghi nhận (cuối phiên)

1. Trong lúc làm việc không viết file kaizen: sửa kết quả của việc trước, nói thẳng lỗi trong báo cáo,
   rồi quay lại việc của user.
2. Cuối phiên, đọc transcript của phiên (`.jsonl`), không đọc theo trí nhớ. Mỗi điều đáng chú ý, hỏi
   theo thứ tự; câu đầu tiên trả lời "có" quyết định:
   - **Có hại không quay lại được** (secret lộ ra ngoài, ghi sai dữ liệu người khác đọc, gửi sai, bước
     không quay lại được làm sai)? → ghi file.
   - **User quyết một điều lâu dài** ("từ nay", "luôn", "mọi …") khác với điều harness đang hướng dẫn? →
     ghi file.
   - **Harness hướng dẫn sai hay thiếu**: làm đúng chữ mà ra sai, một câu đọc ra hai nghĩa dẫn tới hai
     việc khác nhau, một hook hay script chạy sai? → ghi file.
   - **Phát hiện muộn điều có thể kiểm từ đầu và đủ để đổi quyết định**, kể cả hỏi đáp không có plan? →
     ghi file. Phân biệt thiếu nguồn, hiểu sai, thiếu quyền và trạng thái đổi sau duyệt.
   - **Lỗi đơn lẻ còn lại** mà có bằng chứng agent làm sai hướng dẫn rõ? → chỉ thêm một dòng tên kiểu lỗi
     vào `~/Desktop/kaizen-sai-so.md` (không chuyện, không ngày). Kiểu lỗi đã có trong file đó hay trong
     `counts.md` thì ghi file kaizen, vì nó đã lặp qua nhiều phiên.
   - Còn lại (một biến thể lệnh hook không bắt, cảm nhận của một phiên, lỗi của chỉ dẫn gốc của Claude
     Code mà user không sửa được): không ghi.
   Agent được từ chối ghi điều không qua bộ lọc này, kể cả khi trong phiên có người gợi ý ghi; báo cáo
   nói một dòng vì sao.
3. File: `~/Desktop/kaizen-<yymmdd>-<slug>.md`, tiếng Việt, tự đứng được (không trỏ tới plan hay file
   tạm). Cùng kiểu lỗi đã có file: thêm mục `## Lần lặp` vào file đó.
   - `# <một dòng>`, rồi `Phiên: <việc> (session <id>)`.
   - `## Chuyện đã xảy ra`: các bước có giờ, lời user nguyên văn, cái giá với user. Secret ghi
     `[redacted]`.
   - `## Vì sao qua bộ lọc`: bằng chứng, ai phát hiện, lúc nào đã có thể biết, phép kiểm nào sẽ phát hiện.
     Ghi nhóm việc, phiên bản luật, model và việc giao scout nếu xác định được. Không đoán phần còn thiếu.
   - `## Hướng`: hỏi lên một tầng trước (điểm 8): nguyên tắc nào thiếu hay bị hiểu sai, nền
     tảng đã làm chưa, gỡ gì được; thêm luật hay hook là phương án cuối.
   Quyết định của user thay các mục trên bằng: `## Quyết định` (nguyên văn, giờ, câu hỏi đã hỏi),
   `## Căn cứ`, `## Mọi chỗ phải sửa` (`grep` khái niệm đổi trong repo đích).
4. Không đề nghị áp kaizen; user mở phiên riêng cho việc đó.

## Áp (phiên user mở cho kaizen)

- File kaizen là góc nhìn của agent đã viết nó: đọc lại transcript, kiểm nguyên nhân tại nguồn (hook:
  chạy lại lệnh thật) trước khi tin.
- Câu hỏi đầu tiên cho mỗi file là "có cần đổi gì không", mặc định không. Luật của một hệ thống riêng
  (một VPS, một DB, dữ liệu của một repo) thuộc repo của hệ thống đó, không vào harness.
- Thói quen hay sở thích riêng của user (cách họ duyệt, cách họ muốn bàn việc) vào `~/.claude/rules/mine/`
  trên từng máy; điều đúng với mọi người dùng thì mới đưa vào harness. `rules/mine/` không có git: cho user
  duyệt trước khi ghi, chép file cũ vào `~/.claude/backups/`, thêm vào file của từng máy chứ không chép đè.
- Bàn mọi file với user, chốt hết, rồi áp tất cả dưới một plan, mỗi repo một PR. Thứ tự ưu tiên: gỡ hay
  sửa câu đang có; một dữ kiện trong `~/.claude/knowledge/`; một hook chỉ khi việc sai chạm người khác
  hay không quay lại được và máy nhận ra chắc chắn (điểm 8). Mỗi hook, luật mới ghi mục đích
  và điều kiện gỡ.
- Trước khi bỏ chi tiết của một lỗi lặp hoặc lỗi có thể làm đổi quyết định, giữ ca hồi quy giả lập không
  chứa dữ liệu riêng. Dùng test tự động nếu có thể. Với hành vi điều tra và ủy quyền, theo
  `docs/decision-checks/README.md` của repo harness. Chấm độc lập cả báo đạt sai và hỏi thừa.
  Nếu chưa thử được trong ngân sách, ghi chưa đo. Số lần cộng dồn trong `counts.md` không phải tỷ lệ.
- Phiên áp xử lý hết trong phiên, không ghi file kaizen mới, kể cả khi hook `session-end` nhắc.
- Áp xong: xoá file kaizen; cộng số của chúng và các dòng trong `~/Desktop/kaizen-sai-so.md` vào `counts.md`
  (không chuyện, không ngày) trong cùng PR, rồi xoá file sai số đó.
