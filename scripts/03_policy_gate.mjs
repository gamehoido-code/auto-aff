import { Type } from '@google/genai';
import fs from 'fs/promises';
import path from 'path';
import 'dotenv/config';
import { createGeminiClient, hasValidGeminiKey } from './lib/gemini_pool.mjs';

if (!hasValidGeminiKey()) {
  console.error('[FATAL] Thiếu GEMINI_API_KEY hợp lệ trong .env hoặc Gemini Key Pool.');
  process.exit(1);
}

const ai = createGeminiClient();

const HARD_BANNED_TERMS = [
  'trị dứt điểm',
  'chữa khỏi',
  'cam kết 100%',
  'hiệu quả 100%',
  'tốt nhất thị trường',
  'số 1 việt nam',
  'giá hủy diệt',
  'rẻ nhất sàn',
  'nhấp vào link bên dưới để mua trên shopee',
  'qua lazada mua'
];

const complianceSchema = {
  type: Type.OBJECT,
  properties: {
    risk_level: { type: Type.STRING, enum: ['LOW', 'MEDIUM', 'HIGH'] },
    detected_sensitive_category: { type: Type.STRING },
    compliance_warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    extra_forbidden_words: { type: Type.ARRAY, items: { type: Type.STRING } },
    platform_cta_rules: {
      type: Type.OBJECT,
      properties: {
        tiktok: { type: Type.STRING },
        facebook_reels: { type: Type.STRING },
        youtube_shorts: { type: Type.STRING }
      },
      required: ['tiktok', 'facebook_reels', 'youtube_shorts']
    }
  },
  required: [
    'risk_level',
    'detected_sensitive_category',
    'compliance_warnings',
    'extra_forbidden_words',
    'platform_cta_rules'
  ]
};

async function runStage3(jobInput, commissionRateArg = '0.08') {
  const jobFolder = jobInput.endsWith('.json')
    ? path.dirname(path.resolve(jobInput))
    : path.resolve('./jobs', jobInput);

  const rawData = JSON.parse(await fs.readFile(path.join(jobFolder, '01_raw.json'), 'utf-8'));
  const auditData = JSON.parse(await fs.readFile(path.join(jobFolder, '02_audit.json'), 'utf-8'));

  const commissionRate = parseFloat(commissionRateArg) || 0.08;
  const estCommissionPerOrder = Math.round(rawData.price_min * commissionRate);
  const estRevenuePer10kViews = estCommissionPerOrder * 6;

  console.log(`>>> [Stage 3] Đang kiểm duyệt chính sách & tính toán hiệu quả cho: ${auditData.clean_name}`);

  const isAffiliateLinkReady = Boolean(rawData.affiliate_url) && rawData.affiliate_url !== rawData.source_url;
  const hasCleanImages = (auditData.usable_reference_images || []).length > 0;
  const visualPipelineStrategy = hasCleanImages ? 'DIRECT_VEO_REFERENCE' : 'OUTPAINT_CLEANUP_FIRST';

  const promptText = `
Bạn là Chuyên gia Kiểm duyệt Chính sách Nội dung Thương mại Điện tử (TikTok Shop, Meta Reels, YouTube Shorts).
Hãy đánh giá rủi ro chính sách cho sản phẩm sau:

- Tên sản phẩm: ${auditData.clean_name}
- Công dụng chính: ${auditData.core_benefits.join('; ')}
- Mô tả gốc từ shop: ${(rawData.description || '').slice(0, 1500)}
- Góc khuất sản phẩm: ${auditData.honest_flaw.flaw_statement}
`;

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: [{ text: promptText }],
    config: {
      responseMimeType: 'application/json',
      responseSchema: complianceSchema,
      temperature: 0.1
    }
  });

  const policyAudit = JSON.parse(response.text);

  const allForbiddenTerms = Array.from(
    new Set([...HARD_BANNED_TERMS, ...policyAudit.extra_forbidden_words.map((w) => w.toLowerCase())])
  );

  const complianceOutput = {
    product_id: rawData.product_id,
    gate_status: policyAudit.risk_level === 'HIGH' ? 'WARN_MANUAL_REVIEW' : 'PASS',
    affiliate_link_check: {
      is_tracking_link: isAffiliateLinkReady,
      url: rawData.affiliate_url,
      warning: isAffiliateLinkReady ? null : 'Đang dùng link gốc chưa qua rút gọn Affiliate!'
    },
    unit_economics: {
      price_vnd: rawData.price_min,
      commission_rate_pct: +(commissionRate * 100).toFixed(1),
      est_commission_per_order_vnd: estCommissionPerOrder,
      est_revenue_per_10k_views_vnd: estRevenuePer10kViews
    },
    visual_gate: {
      strategy: visualPipelineStrategy,
      clean_image_count: auditData.usable_reference_images.length,
      selected_references: hasCleanImages
        ? auditData.usable_reference_images.slice(0, 3)
        : auditData.backup_reference_image
        ? [auditData.backup_reference_image]
        : []
    },
    ...policyAudit,
    forbidden_terms: allForbiddenTerms
  };

  const outPath = path.join(jobFolder, '03_compliance.json');
  await fs.writeFile(outPath, JSON.stringify(complianceOutput, null, 2), 'utf-8');

  console.log(`\n✅ HOÀN TẤT STAGE 3! Lưu tại: ${outPath}`);
}

const target = process.argv[2];
const commissionArg = process.argv[3] || '0.08';

if (!target) {
  console.error('Cách dùng: node scripts/03_policy_gate.mjs <product_id> [ty_le_hoa_hong]');
  process.exit(1);
}

runStage3(target, commissionArg).catch((err) => {
  console.error('[FATAL STAGE 3]:', err);
  process.exit(1);
});
