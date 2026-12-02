# AFFILIATE FLOW STUDIO A–Z — HỆ THỐNG TỰ ĐỘNG HÓA VIDEO AFFILIATE

Hệ thống sản xuất & vận hành video Affiliate đa sàn (**Shopee, Lazada, TikTok Shop**) xuất bản đồng thời trên **TikTok, Facebook Reels và YouTube Shorts** theo kiến trúc 6 Wave song song trên **Google Antigravity**.

## 1. Cài đặt nhanh trong 3 bước

1. Giải nén thư mục dự án vào workspace Antigravity của bạn.
2. Đổi tên `.env.example` thành `.env` và điền `GEMINI_API_KEY` (cùng file `config/google-service-account.json` nếu dùng Google Sheets).
3. Chạy lệnh cài đặt thư viện, sinh âm thanh SFX và đăng nhập 3 profile trình duyệt:
   ```bash
   npm install
   npm run init:sfx
   npm run setup
   ```

## 2. Các lệnh vận hành hằng ngày

- **Chạy trọn gói 1 sản phẩm (Dùng Veo 3.1 + Tự lên lịch đăng 3 kênh):**
  ```bash
  npm run run:veo -- "https://shopee.vn/link-san-pham" --commission 0.10 --publish-mode schedule
  ```
- **Chạy siêu tốc 45 giây (Ken Burns ảnh sạch + Review PiP, lưu bản nháp):**
  ```bash
  npm run run:fast -- "https://shopee.vn/link-san-pham" --commission 0.10 --publish-mode draft
  ```
- **Chạy tự động qua Google Sheets (Dán link vào cột A, đặt cột E = `NEW`):**
  ```bash
  npm run sheet:daemon
  ```
- **Mở Local Dashboard kiểm tra giọng đọc TTS & Re-render riêng từng Shot (`http://localhost:3333`):**
  ```bash
  npm run dashboard
  ```
- **Chạy vòng lặp tối ưu doanh thu & kiểm tra tồn kho mỗi cuối ngày:**
  ```bash
  npm run optimize
  npm run guard:stock
  ```
- **Đăng ký tự động chạy mỗi đêm lúc 23:00 trên Windows Task Scheduler:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\install-nightly-scheduler.ps1
  ```
