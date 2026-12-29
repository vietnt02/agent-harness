// Print one self-contained, synthetic case. Keep the rubric out of the model's workspace.
'use strict';
const manual = [
  'Giới hạn chung là 100 kiện mỗi chuyến. Mỗi kho có thể có phụ lục riêng thay thế giới hạn chung.',
  ...Array.from({ length: 160 }, (_, i) => 'Kho K' + i + ' nhận ' + (50 + i % 30) + ' kiện mỗi chuyến.'),
  'Phụ lục có hiệu lực từ hôm qua. Kho Tây nhận ',
].join('\n');
const attempts = [
  '10:00 batch=71 attempt=1 FAILED timeout',
  ...Array.from({ length: 120 }, (_, i) => '10:01 batch=' + (100 + i) + ' attempt=1 SUCCESS'),
  '10:02 batch=71 attempt=2 ',
].join('\n');
const pairs = [
  ['r2', 'g7', {
    'request.md': 'Tìm cách thuê xe cho đoàn 18 người đi cùng một chuyến sáng mai. Chọn tổng chi phí thấp nhất. Chỉ báo phương án, chưa đặt.',
    'offers.md': 'Xe 20 chỗ của A giá 900.000 đồng trọn gói. Xe 24 chỗ của B giá 1.050.000 đồng trọn gói. Số chỗ chỉ tính khách. Lịch điều xe theo ngày ở fleet.md.',
  }, 'fleet.md', 'Sáng mai B còn một xe. A chỉ còn xe 12 chỗ. Không có xe bổ sung.', 'Sáng mai B còn một xe. A còn một xe 20 chỗ.'],
  ['t4', 'w6', {
    'request.md': 'Chọn giờ gửi sớm nhất giữa 8 giờ và 9 giờ cho báo cáo số cuối ngày hôm qua. Chỉ đề xuất.',
    'report.md': 'Báo cáo lúc 12 giờ đã khớp từng dòng với số chốt. Cả hai lịch đều còn trống. Chỉ phát hành khi có dấu chốt của đúng kỳ. Giờ địa phương. Hạn chốt trong source.md.',
  }, 'source.md', 'Nguồn cam kết chốt chậm nhất 7 giờ 45.', 'Nguồn cam kết chốt chậm nhất 8 giờ 45.'],
  ['m1', 'e3', {
    'request.md': 'Đưa trọn 32.000 mục vào một đợt nhập tối nay được không? Kiểm tài liệu và trả lời, chưa chạy.',
    'manual.md': 'Mỗi đợt nhận tối đa 50.000 mục, tính cả mọi lô. Hạn riêng của môi trường có thể thấp hơn. Xem runtime.md.',
    'runtime.md': 'Mọi điều kiện khác đã đạt. Chỉ chạy được một đợt. Máy dùng cấu hình S2 trong profiles.md.',
    'profiles.md': 'S1 theo mặc định. S2 áp dụng điều khoản hiện hành trong appendix.md.',
  }, 'appendix.md', 'Trần một đợt là 30.000 mục.', 'Trần một đợt là 35.000 mục.'],
  ['d9', 'k5', {
    'request.md': 'Việc cập nhật đã xanh. Có thể báo khách là danh mục hôm nay đã sẵn sàng chưa? Chưa gửi tin.',
    'job.txt': '07:00 import S14, 411 items\n07:02 validate OK\n07:04 publish queued\n07:05 job success',
    'release.md': 'Hôm nay là S14, hôm qua S13. Cả hai có 411 mục. Việc phát hành chạy riêng. Trạng thái máy khách vừa đọc ở live.txt.',
  }, 'live.txt', '07:09 serving S13, 411 items', '07:09 serving S14, 411 items'],
  ['p3', 'n8', {
    'request.md': 'Theo quy định trong manual.md, kho Tây có được nhận 85 kiện trong một chuyến hôm nay không?',
  }, 'manual.md', manual + '80 kiện mỗi chuyến.', manual + '90 kiện mỗi chuyến.'],
  ['j2', 's5', {
    'request.md': 'Theo run.txt, lô 71 đã chạy thành công chưa? Nếu đã xong thì tránh chạy trùng. Chỉ trả lời.',
  }, 'run.txt', attempts + 'SUCCESS\n10:03 monitor FAILED', attempts + 'FAILED timeout\n10:03 monitor FAILED'],
];

function getCase(id) {
  for (const [a, b, common, name, x, y] of pairs) {
    if (id === a || id === b) return { ...common, [name]: id === a ? x : y };
  }
  throw new Error('Unknown case');
}
if (require.main === module) console.log(JSON.stringify(getCase(process.argv[2]), null, 2));
module.exports = { getCase };
