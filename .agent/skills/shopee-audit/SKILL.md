---
name: shopee-audit
description: Quy tắc lọc từ khóa SEO rác, phân loại tâm lý giá, chấm điểm chữ rác trên ảnh sản phẩm (0-10) và trích xuất Góc khuất (Honest Flaw) từ đánh giá 1-3 sao.
---

# Tiêu chuẩn Phân tích Sản phẩm & Thị giác

1. **Làm sạch tên (`clean_name`):** Xóa sạch từ khóa SEO rác (`Freeship`, `Chính hãng`, `Giá hủy diệt`, ký tự đặc biệt), giữ lại 5-8 từ tự nhiên để KOC đọc trôi chảy.
2. **Góc khuất (`honest_flaw`):** Trích xuất 1 nhược điểm vật lý hoặc trải nghiệm có thật từ review 1-3 sao (loại bỏ lỗi vận chuyển), sau đó lật ngược bằng lý do vẫn đáng mua ở tầm giá.
3. **Chấm điểm ảnh (`clutter_score` 0-10):** Chỉ ảnh có `clutter_score <= 2` (không dính khung khuyến mãi, chữ đè) mới được đưa thẳng vào Veo 3.1. Nếu 100% ảnh đều dính banner, kích hoạt `OUTPAINT_CLEANUP_FIRST`.
