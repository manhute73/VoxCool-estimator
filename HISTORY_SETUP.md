# Lịch sử tính toán & báo cáo

## Luồng dữ liệu
- Khi bấm tính và kết quả hợp lệ: `POST /api/calculation-history`. Không gửi tên, công ty, email hoặc địa điểm; chỉ lưu snapshot số liệu/cấu hình/kết quả, phiên bản commit và UUID phiên ẩn danh. Mã phiên lưu trong sessionStorage của tab (không phải tài khoản khách hàng). Cùng phiên + fingerprint snapshot + phiên bản được deduplicate trên DB.
- Khi bấm tải Word / gửi yêu cầu: bắt buộc email hợp lệ, công ty và địa điểm; gửi yêu cầu còn cần họ tên. Backend liên kết theo snapshot và mã phiên (không tin ID tính toán do client gửi). Tạo báo cáo một lần theo snapshot + thông tin khách hàng + phiên bản; lưu file gốc, SHA-256, rồi mới trả Word hoặc gửi SMTP. Báo cáo mới nếu thông tin báo cáo thay đổi. Các giá trị đầu vào do trình duyệt cung cấp, không phải báo giá đã kiểm chứng.
- Nhật ký riêng: `ready` nghĩa là server đã tạo/trả file, không chứng minh trình duyệt đã lưu xuống đĩa. `accepted` là SMTP chấp nhận, không chứng minh email vào inbox. Nếu SMTP lỗi hoặc trạng thái chưa rõ, không tự động gửi lại cùng request ID, tránh gửi trùng khi function crash. Người quản trị có thể tải Word và gửi thủ công sau khi kiểm tra trạng thái.
- Admin đăng nhập một lần bằng mật khẩu dùng chung, được kiểm tra phía server bằng scrypt. Backend kiểm tra chữ ký token và thời hạn 30 phút trước mỗi truy vấn lịch sử; token chỉ lưu trong RAM, khi chuyển về khách hàng/tải lại trang thì đăng xuất. Không lưu mật khẩu trong HTML/JS. Giới hạn đăng nhập 5 lần/15 phút/IP qua RPC database. Đổi password hash hoặc signing secret vô hiệu hóa token cũ trên deployment mới. CSV xuất trang đang xem, có xử lý chuỗi công thức độc hại.
- File trong bucket private: chỉ service role có quyền; API Admin kiểm tra token ký server trước mỗi lần tải, kiểm SHA-256 trước trả file. Không có link public.

## Kích hoạt (không chạy SQL trên Production trước khi Preview được kiểm chứng)
1. Tạo một Supabase project thử nghiệm, chạy `supabase/report-history.sql` bằng SQL Editor. Không dùng chung môi trường Production cho Preview. Script idempotent đối với schema mới này. Kiểm tra RLS, quyền bảng và bucket riêng tư trước khi nhập dữ liệu.
2. Dùng mật khẩu Admin dùng chung. Tạo salt ngẫu nhiên 16 byte, hash scrypt 32 byte dạng `scrypt:<salt hex>:<hash hex>` và signing secret ngẫu nhiên 32 byte. Cấu hình riêng theo môi trường; đổi mật khẩu trước Production nếu mật khẩu đã từng công khai. Không cần tài khoản Supabase Auth riêng cho lịch sử.
3. Trong Vercel → Settings → Environment Variables, scope riêng cho Preview (project Supabase thử nghiệm) và sau khi duyệt mới scope Production:

| Tên | Giá trị |
|---|---|
| HISTORY_ENABLED | true |
| HISTORY_ALLOW_PREVIEW | true chỉ trên Preview thử nghiệm (mặc định tắt) |
| HISTORY_SUPABASE_URL | https://<project-ref>.supabase.co (không có slash cuối) |
| HISTORY_SUPABASE_SECRET_KEY | Secret API key `sb_secret_...`, chỉ backend |
| ADMIN_PASSWORD_HASH | Salt + scrypt hash, Sensitive |
| ADMIN_SESSION_SECRET | 64 ký tự hex ngẫu nhiên, Sensitive |

Ưu tiên khóa API mới; biến legacy `HISTORY_SUPABASE_SERVICE_ROLE_KEY` vẫn được hỗ trợ nếu không cấu hình khóa mới. Các biến publishable/anon và UUID allowlist cũ không còn được dùng cho lịch sử.

Không đặt secret/service role key trong HTML/JS public, GitHub hoặc log. Không dùng các key cấu hình giao diện cũ để truy cập lịch sử. Biến SMTP hiện tại giữ nguyên; Preview vẫn kiểm allowlist email nhận thử nghiệm hiện có. Visual Editor (?preview=1) không lưu dữ liệu hay gửi email. Không cấu hình biến Preview trỏ Production.

4. Redeploy branch Preview; đăng nhập Admin một lần bằng mật khẩu đã cấu hình và xác minh một chuỗi: tính hai lần trùng (1 row), thay số liệu (row mới), tải Word (email + file private + event), gửi cùng yêu cầu (cùng file), gửi lỗi (không tự retry cùng ID), thử mật khẩu sai, không token hoặc token hết hạn (401). Kiểm tra trang khách hàng cả VI/EN.
5. Khi đã duyệt mới chạy SQL trên Supabase Production, thêm biến Production, merge/deploy. Khi chưa bật HISTORY_ENABLED, API tính toán trả history_disabled và luồng Word/SMTP cũ tiếp tục chạy; chưa có lịch sử thực. Nếu bật nhưng thiếu kết nối, lưu tính toán báo lỗi và cho thử lại; tạo Word/gửi email không trả thành công giả khi lưu file thất bại.


### Ngoại lệ kiểm thử trước Production (2026-12-21)
Chủ dự án phê duyệt sử dụng project Supabase chính khi chưa có dữ liệu thật làm môi trường kiểm thử tạm thời. Chỉ bật HISTORY_ENABLED và HISTORY_ALLOW_PREVIEW ở branch `feat/customer-report-history`, với Preview được Vercel Authentication bảo vệ; Production giữ HISTORY_ENABLED=false. Chỉ sử dụng dữ liệu giả và địa chỉ email nội bộ đã được phép. Trước khi mở Production, kiểm tra và dọn đúng dữ liệu thử nghiệm (bao gồm object Storage), gỡ các biến HISTORY_* khỏi Preview, thu hồi khóa đã cấp cho Preview (kể cả các deployment cũ), cấu hình lại khóa Production nếu dùng chung khóa, rồi xác minh Production không còn dùng chung quyền với Preview. Không biến ngoại lệ này thành quy trình lâu dài.

## Vận hành và giới hạn
- Chọn thời gian giữ lịch sử, quyền xóa dữ liệu và quy trình backup DB + Storage với công ty trước khi ghi dữ liệu thật. Chưa có tự xóa/nén file; xóa DB không tự xóa object Storage. Phải xóa object và row tương ứng theo quy trình quản trị.
- Rate limit trong DB dùng HMAC IP (không lưu IP thô) theo cửa sổ 15 phút, bổ trợ rate limit sẵn có; không phải hệ thống chống bot hoàn chỉnh. Nên theo dõi dung lượng và bật bảo vệ chống abuse của host trước khi mở rộng.
- Các lượt tính toán chưa gửi thành công chỉ giữ trong bộ nhớ trang, có tự retry một lần và nút thử lại; nếu khách đóng tab/mất mạng trước lưu thành công không bảo đảm ghi được lượt đó.
- Chưa tích hợp workflow gửi lại email từ tab Admin; có thể tải file gốc để gửi thủ công. Cổng đăng nhập Admin đã được thay bằng xác thực server; các API/luồng cấu hình kỹ thuật và Visual Editor được chuyển sang API settings xác thực (xem mục cuối). Token dạng bearer chỉ hết hiệu lực khi hết hạn hoặc đổi khóa/hash; đăng xuất xóa token phía trình duyệt. Mật khẩu dùng chung không có phân quyền hoặc nhật ký theo từng người.
- SQL và API mới phải được kiểm thử với Supabase Preview thật trước khi bật Production.


## Chuyển cấu hình cloud sang Supabase mới
- Khôi phục bản sao lưu 21/12/2026 gồm `client_theme`, `client_translations`, `fixed_config`, giữ nguyên dữ liệu và timestamp. SHA-256 file backup: `daede11892a0ff3a32530fd459efba31e8de27c24cdc707766cca68394e845f0`. File dữ liệu không ghi vào GitHub.
- Chạy `supabase/cloud-settings.sql` ở môi trường chưa có bảng; không chạy lại nếu bảng đã tồn tại. Bảng chỉ cho service role truy cập. API GET `/api/settings` trả danh sách các cấu hình công khai của giao diện hiện tại, POST yêu cầu phiên Admin ký server và xác minh same-origin. Cấu hình vẫn hoạt động nếu HISTORY_ENABLED=false, miễn URL/key backend và cấu hình mật khẩu tồn tại.
- `client_theme` thuộc giao diện cũ, giữ nguyên để lưu trữ, không tự áp dụng sang `client_theme_dark_industrial_v1` vì ID bố cục khác nhau; dữ liệu backup không có bản ghi Dark Industrial. Visual Editor iframe cùng origin sử dụng phiên Admin từ parent khi lưu.
- Trước cutover Production, yêu cầu tạm ngừng chỉnh sửa cấu hình trên website cũ, lấy bản export cuối và đối chiếu/đồng bộ nếu thay đổi. Không xóa database cũ. Sau cutover xác minh cả đọc dữ liệu và lưu có xác thực. Không commit dữ liệu cấu hình khách hàng hay secret vào repo.
