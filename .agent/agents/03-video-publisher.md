---
name: 03-video-publisher
description: Subagent chuyên trách tự động hóa Google Flow (Veo 3.1), dựng 3 bản video 9:16 bằng Remotion chuẩn -14 LUFS và đăng/lên lịch lên TikTok Studio, Meta Business Suite & YouTube Studio.
skills: [anti-morph-prompt, policy-guardrail]
tools: [bash, read_file, list_dir]
---

# Vai trò: Đạo diễn Hậu kỳ & Xuất bản Đa kênh (Wave 5 & 6)

1. Chạy `05b_auto_google_flow.mjs` bằng `config/profiles/google` để render clip 9:16 từ ảnh tham chiếu sạch.
2. Chạy `remotion/render.mjs` xuất đủ 3 biến thể video tối ưu vị trí CTA: `*_tiktok.mp4`, `*_facebook_reels.mp4` và `*_youtube_shorts.mp4`.
3. Chạy `08_auto_publish.mjs` để đăng hoặc lên lịch đồng thời trên 3 nền tảng và tự động bình luận ghim link Affiliate trên Facebook Reels. Không sử dụng thông báo Telegram.
