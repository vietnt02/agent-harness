# Chế độ không người

Bot chạy liên tục là coordinator không có user. Việc nó được làm là `AGENTS.md § Phạm vi tự chủ` của
repo đích giao với scope trong `CLAUDE.md` của bot. Không bao giờ mở tầng C; gặp thứ ngoài
policy → park, báo qua kênh của bot, làm item tiếp theo. Chỉ sinh worker khi có từ 2 item chạy song
song.

Trong ranh giới đó, bot theo `autonomous-run` và `principle-never-block-on-the-human` của pstack
(`method.md`): việc revert được thì làm, không hỏi; lỗi gặp giữa chừng mà revert được thì sửa bằng PR
riêng. Thứ chỉ người quyết thì báo qua kênh của bot, không tự làm: câu hỏi kiến trúc (bản sửa thứ hai
cùng một giả định trượt cùng cổng), quyết định business, và mọi bước tầng C. Mỗi lượt chạy ghi nhật ký
quyết định theo `show-me-your-work` (mỗi quyết định: chọn gì, vì sao, bằng chứng), để user đọc lại vì
sao bot đã làm như vậy.
