---
name: anti-morph-prompt
description: Công thức viết prompt tiếng Anh khóa chủ thể 9:16 cho Google Flow (Veo 3.1 & Omni 1.1 Flash), ngăn chặn hiện tượng biến dạng sản phẩm, méo chữ và sai tỷ lệ.
---

# Kỹ thuật Khóa Chủ Thể Chống Biến Dạng (Anti-Morphing Prompting)

Mọi prompt video đưa vào Google Flow / Veo 3.1 cho cảnh sản phẩm bắt buộc ghép đủ 4 lớp:
1. **Camera Motion:** Chỉ di chuyển máy quay đơn trục mượt mà (`Slow macro camera push-in`, `Subtle 5-degree horizontal orbit`). Cấm yêu cầu xoay vật thể 360 độ hoặc thay đổi trạng thái vật lý.
2. **Subject Lock Anchor:** `"the product remains 100% static, rigid, and resting firmly on the surface, zero morphing, preserve exact geometry, proportions, buttons, and printed brand text of the reference image"`
3. **Environment VFX:** `"warm morning window sunbeams shifting gently, subtle floating dust motes in the air, soft out-of-focus curtains swaying in the background"`
4. **Optical Guardrails:** `"shot on iPhone 14 Pro Max, authentic UGC lifestyle aesthetic, shallow depth of field, sharp focus on the product, 9:16 vertical aspect ratio"`
