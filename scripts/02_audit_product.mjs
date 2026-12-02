import { Type } from '@google/genai';
import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import 'dotenv/config';
import { createGeminiClient, hasValidGeminiKey } from './lib/gemini_pool.mjs';

if (!hasValidGeminiKey()) {
  console.error('[FATAL] Thiếu GEMINI_API_KEY hợp lệ trong .env hoặc Gemini Key Pool.');
  process.exit(1);
}

const ai = createGeminiClient();

async function fileToGenerativePart(filePath, indexLabel) {
  const resizedBuffer = await sharp(filePath)
    .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();

  return [
    { text: `[${indexLabel}]` },
    {
      inlineData: {
        data: resizedBuffer.toString('base64'),
        mimeType: 'image/jpeg'
      }
    }
  ];
}

const auditSchema = {
  type: Type.OBJECT,
  properties: {
    clean_name: { type: Type.STRING },
    price_tier: {
      type: Type.STRING,
      enum: ['IMPULSE_UNDER_150K', 'CONSIDERED_150K_TO_500K', 'HIGH_TICKET_OVER_500K']
    },
    pricing_psychology: { type: Type.STRING },
    core_benefits: { type: Type.ARRAY, items: { type: Type.STRING } },
    target_persona: { type: Type.STRING },
    honest_flaw: {
      type: Type.OBJECT,
      properties: {
        flaw_statement: { type: Type.STRING },
        reframe_for_koc: { type: Type.STRING },
        source_evidence: { type: Type.STRING }
      },
      required: ['flaw_statement', 'reframe_for_koc', 'source_evidence']
    },
    image_audits: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          image_index: { type: Type.INTEGER },
          category: {
            type: Type.STRING,
            enum: ['CLEAN_HERO', 'CLEAN_DETAIL', 'IN_USE_LIFESTYLE', 'MESSY_BANNER']
          },
          clutter_score: { type: Type.INTEGER },
          camera_angle: { type: Type.STRING },
          veo_usability_note: { type: Type.STRING }
        },
        required: ['image_index', 'category', 'clutter_score', 'camera_angle', 'veo_usability_note']
      }
    }
  },
  required: [
    'clean_name',
    'price_tier',
    'pricing_psychology',
    'core_benefits',
    'target_persona',
    'honest_flaw',
    'image_audits'
  ]
};

async function runStage2(jobInput) {
  const rawJsonPath = jobInput.endsWith('.json')
    ? path.resolve(jobInput)
    : path.resolve('./jobs', jobInput, '01_raw.json');

  const jobFolder = path.dirname(rawJsonPath);
  const rawData = JSON.parse(await fs.readFile(rawJsonPath, 'utf-8'));

  const productImages = rawData.local_assets?.product_images || [];
  if (productImages.length === 0) {
    throw new Error('Không tìm thấy ảnh sản phẩm nào trong 01_raw.json để phân tích Vision.');
  }

  console.log(`>>> [Stage 2] Đang phân tích ${productImages.length} ảnh & dữ liệu sản phẩm: ${rawData.product_id}`);

  const imageParts = [];
  for (let i = 0; i < productImages.length; i++) {
    const parts = await fileToGenerativePart(productImages[i], `IMAGE_${i + 1}`);
    imageParts.push(...parts);
  }

  const lowStarText =
    rawData.low_star_reviews?.length > 0
      ? rawData.low_star_reviews
          .slice(0, 10)
          .map((r) => `- [${r.rating} sao | Phân loại: ${r.variant}]: "${r.comment}"`)
          .join('\n')
      : 'Không có review 1-3 sao. Hãy suy luận nhược điểm vật lý/trải nghiệm thực tế dựa trên mức giá và thông số.';

  const promptText = `
Bạn là Chuyên gia Phân tích Dữ liệu TMĐT Việt Nam và Đạo diễn Hình ảnh AI (Google Flow / Veo 3.1).
Hãy phân tích dữ liệu sản phẩm dưới đây để phục vụ sản xuất video Affiliate 60 giây chuyển đổi cao:

- Sàn: ${rawData.platform}
- Tiêu đề gốc: ${rawData.raw_title}
- Khoảng giá: ${rawData.price_min.toLocaleString('vi-VN')}đ - ${rawData.price_max.toLocaleString('vi-VN')}đ
- Đã bán: ${rawData.sold_count} | Điểm TB: ${rawData.rating_avg}
- Thông số kỹ thuật: ${(rawData.attributes || []).join(' | ')}
- Mô tả sản phẩm:
${(rawData.description || '').slice(0, 2500)}

- Đánh giá thấp sao (1-3 sao) từ người mua thật:
${lowStarText}

NHIỆM VỤ QUAN TRỌNG:
1. Lọc bỏ rác SEO khỏi tên sản phẩm để KOC đọc trôi chảy.
2. Tìm ra "Góc khuất" (honest_flaw): Một điểm trừ có thật khiến khách hàng cảm thấy KOC review công tâm, nhưng không làm mất đi giá trị cốt lõi của sản phẩm.
3. Chấm điểm từng ảnh (IMAGE_1 đến IMAGE_${productImages.length}) từ 0 (sạch hoàn toàn) đến 10 (chữ giảm giá/banner che kín). Chỉ gắn nhãn CLEAN_HERO / CLEAN_DETAIL cho ảnh thực sự sạch chữ (clutter_score <= 2).
`;

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: [...imageParts, { text: promptText }],
    config: {
      responseMimeType: 'application/json',
      responseSchema: auditSchema,
      temperature: 0.2
    }
  });

  const auditResult = JSON.parse(response.text);

  const mappedImages = auditResult.image_audits
    .map((item) => {
      const fileIdx = item.image_index - 1;
      return {
        ...item,
        file_path: productImages[fileIdx] || null
      };
    })
    .filter((item) => item.file_path !== null);

  const usableReferenceImages = mappedImages
    .filter((img) => img.category !== 'MESSY_BANNER' && img.clutter_score <= 2)
    .sort((a, b) => a.clutter_score - b.clutter_score);

  const leastClutteredBackup = [...mappedImages].sort((a, b) => a.clutter_score - b.clutter_score)[0] || null;

  const finalOutput = {
    product_id: rawData.product_id,
    platform: rawData.platform,
    affiliate_url: rawData.affiliate_url,
    price_min: rawData.price_min,
    ...auditResult,
    image_audits: mappedImages,
    usable_reference_images: usableReferenceImages,
    backup_reference_image: leastClutteredBackup
  };

  const outPath = path.join(jobFolder, '02_audit.json');
  await fs.writeFile(outPath, JSON.stringify(finalOutput, null, 2), 'utf-8');

  console.log(`\n✅ HOÀN TẤT STAGE 2! Lưu tại: ${outPath}`);
}

const target = process.argv[2];
if (!target) {
  console.error('Cách dùng: node scripts/02_audit_product.mjs <product_id>');
  process.exit(1);
}

runStage2(target).catch((err) => {
  console.error('[FATAL STAGE 2]:', err);
  process.exit(1);
});
