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

const metadataSchema = {
  type: Type.OBJECT,
  properties: {
    tiktok: {
      type: Type.OBJECT,
      properties: {
        seo_caption: { type: Type.STRING },
        hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
        cart_anchor_text: { type: Type.STRING }
      },
      required: ['seo_caption', 'hashtags', 'cart_anchor_text']
    },
    facebook_reels: {
      type: Type.OBJECT,
      properties: {
        post_caption: { type: Type.STRING },
        pinned_comment_template: { type: Type.STRING },
        hashtags: { type: Type.ARRAY, items: { type: Type.STRING } }
      },
      required: ['post_caption', 'pinned_comment_template', 'hashtags']
    },
    youtube_shorts: {
      type: Type.OBJECT,
      properties: {
        seo_title: { type: Type.STRING },
        description: { type: Type.STRING },
        tags: { type: Type.ARRAY, items: { type: Type.STRING } }
      },
      required: ['seo_title', 'description', 'tags']
    },
    thumbnail_cover_text: { type: Type.STRING }
  },
  required: ['tiktok', 'facebook_reels', 'youtube_shorts', 'thumbnail_cover_text']
};

function csvEscape(val) {
  const str = String(val ?? '').replace(/\r?\n/g, ' ');
  if (str.includes(',') || str.includes('"')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

async function appendToMasterCsv(rowObj) {
  const masterCsvPath = path.resolve('./jobs/master_publish_schedule.csv');
  const headers = [
    'Created_At',
    'Product_ID',
    'Platform_Source',
    'Clean_Name',
    'Price_VND',
    'Est_Commission_VND',
    'Affiliate_URL',
    'Video_File',
    'TikTok_Caption',
    'Reels_Pinned_Comment',
    'Shorts_Title',
    'Status'
  ];

  let fileExists = true;
  try {
    await fs.access(masterCsvPath);
  } catch {
    fileExists = false;
  }

  const rowLine = [
    rowObj.created_at,
    rowObj.product_id,
    rowObj.platform,
    rowObj.clean_name,
    rowObj.price_min,
    rowObj.est_commission,
    rowObj.affiliate_url,
    rowObj.video_path,
    rowObj.tiktok_caption,
    rowObj.reels_pinned_comment,
    rowObj.shorts_title,
    'READY_TO_POST'
  ]
    .map(csvEscape)
    .join(',');

  if (!fileExists) {
    const initialContent = '\uFEFF' + headers.join(',') + '\n' + rowLine + '\n';
    await fs.writeFile(masterCsvPath, initialContent, 'utf-8');
  } else {
    await fs.appendFile(masterCsvPath, rowLine + '\n', 'utf-8');
  }

  return masterCsvPath;
}

async function runStage7(jobInput) {
  const jobFolder = jobInput.endsWith('.json')
    ? path.dirname(path.resolve(jobInput))
    : path.resolve('./jobs', jobInput);

  const rawData = JSON.parse(await fs.readFile(path.join(jobFolder, '01_raw.json'), 'utf-8'));
  const auditData = JSON.parse(await fs.readFile(path.join(jobFolder, '02_audit.json'), 'utf-8'));
  const complianceData = JSON.parse(await fs.readFile(path.join(jobFolder, '03_compliance.json'), 'utf-8'));
  const scriptData = JSON.parse(await fs.readFile(path.join(jobFolder, '04_script_audio.json'), 'utf-8'));

  const finalOutputDir = path.join(jobFolder, 'final_output');
  await fs.mkdir(finalOutputDir, { recursive: true });

  const videoFilesByPlatform = {
    tiktok: path.join(finalOutputDir, `${rawData.product_id}_tiktok.mp4`),
    facebook_reels: path.join(finalOutputDir, `${rawData.product_id}_facebook_reels.mp4`),
    youtube_shorts: path.join(finalOutputDir, `${rawData.product_id}_youtube_shorts.mp4`)
  };

  console.log(`>>> [Stage 7] Đang đóng gói Metadata SEO đa nền tảng cho: ${auditData.clean_name}`);

  const promptText = `
Bạn là Chuyên gia Tăng trưởng & SEO Video Ngắn (TikTok Shop, Facebook Reels, YouTube Shorts) tại Việt Nam.
Hãy tạo bộ nội dung đăng tải chuẩn chuyển đổi cho video review sản phẩm sau:

- Tên sản phẩm chuẩn: ${auditData.clean_name}
- Mức giá: ${rawData.price_min.toLocaleString('vi-VN')}đ
- Tệp khách hàng: ${auditData.target_persona}
- Công dụng chính: ${auditData.core_benefits.join('; ')}
- Điểm trừ thực tế (Góc khuất): ${auditData.honest_flaw.flaw_statement}
- Hook mở đầu video: ${scriptData.hook_variants?.[0] || scriptData.shots?.[0]?.voiceover_text}
- Từ cấm bắt buộc tránh: ${complianceData.forbidden_terms.join(', ')}

QUY TẮC TỪNG NỀN TẢNG:
1. TikTok: Không nhắc tên Shopee/Lazada, không dán URL. Tập trung từ khóa tìm kiếm ngách.
2. Facebook Reels: Viết caption khơi gợi thảo luận, đặt link ở bình luận ghim dùng đúng chuỗi {{AFFILIATE_URL}}.
3. YouTube Shorts: Tiêu đề chứa từ khóa review/công dụng (dưới 60 ký tự), mô tả tóm tắt công tâm kèm {{AFFILIATE_URL}}.
`;

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: [{ text: promptText }],
    config: {
      responseMimeType: 'application/json',
      responseSchema: metadataSchema,
      temperature: 0.35
    }
  });

  const meta = JSON.parse(response.text);
  const channelLinks = rawData.links_by_channel || {};
  const defaultAffUrl = rawData.affiliate_url || rawData.source_url;
  const reelsAffUrl = channelLinks.reels || defaultAffUrl;
  const shortsAffUrl = channelLinks.shorts || defaultAffUrl;

  const reelsPinnedComment = meta.facebook_reels.pinned_comment_template.replace(/\{\{AFFILIATE_URL\}\}/g, reelsAffUrl);
  const shortsDescription = meta.youtube_shorts.description.replace(/\{\{AFFILIATE_URL\}\}/g, shortsAffUrl);
  const tiktokFullCaption = `${meta.tiktok.seo_caption} ${meta.tiktok.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ')}`;
  const reelsFullCaption = `${meta.facebook_reels.post_caption}\n\n${meta.facebook_reels.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ')}`;

  const packagedJson = {
    product_id: rawData.product_id,
    clean_name: auditData.clean_name,
    affiliate_url: defaultAffUrl,
    links_by_channel: { reels: reelsAffUrl, shorts: shortsAffUrl },
    video_files: videoFilesByPlatform,
    unit_economics: complianceData.unit_economics,
    thumbnail_cover_text: meta.thumbnail_cover_text,
    platforms: {
      tiktok: {
        caption: tiktokFullCaption,
        cart_anchor_text: meta.tiktok.cart_anchor_text
      },
      facebook_reels: {
        caption: reelsFullCaption,
        pinned_comment: reelsPinnedComment
      },
      youtube_shorts: {
        title: meta.youtube_shorts.seo_title,
        description: shortsDescription,
        tags: meta.youtube_shorts.tags
      }
    }
  };

  const jsonOutPath = path.join(finalOutputDir, '07_metadata.json');
  await fs.writeFile(jsonOutPath, JSON.stringify(packagedJson, null, 2), 'utf-8');

  const markdownPack = `# GÓI XUẤT BẢN VIDEO AFFILIATE — ${auditData.clean_name}

- **Mã Job:** \`${rawData.product_id}\` | **Sàn nguồn:** ${rawData.platform.toUpperCase()}
- **Giá bán:** ${rawData.price_min.toLocaleString('vi-VN')}đ | **Hoa hồng dự kiến:** ~${complianceData.unit_economics.est_commission_per_order_vnd.toLocaleString('vi-VN')}đ/đơn
- **Chữ ảnh bìa (Cover Text):** \`${meta.thumbnail_cover_text}\`

---

## 1. TIKTOK (\`${videoFilesByPlatform.tiktok}\`)
* **Tên hiển thị giỏ hàng:** \`${meta.tiktok.cart_anchor_text}\`
\`\`\`text
${tiktokFullCaption}
\`\`\`

---

## 2. FACEBOOK REELS (\`${videoFilesByPlatform.facebook_reels}\`)
* **Caption bài đăng:**
\`\`\`text
${reelsFullCaption}
\`\`\`
* **Bình luận ghim (Link Sub_ID=reels):**
\`\`\`text
${reelsPinnedComment}
\`\`\`

---

## 3. YOUTUBE SHORTS (\`${videoFilesByPlatform.youtube_shorts}\`)
* **Tiêu đề:** \`${meta.youtube_shorts.seo_title}\`
* **Mô tả (Link Sub_ID=shorts):**
\`\`\`text
${shortsDescription}
\`\`\`
* **Tags:** \`${meta.youtube_shorts.tags.join(', ')}\`
`;

  const mdOutPath = path.join(finalOutputDir, 'publish_pack.md');
  await fs.writeFile(mdOutPath, markdownPack, 'utf-8');

  const masterCsvPath = await appendToMasterCsv({
    created_at: new Date().toISOString(),
    product_id: rawData.product_id,
    platform: rawData.platform,
    clean_name: auditData.clean_name,
    price_min: rawData.price_min,
    est_commission: complianceData.unit_economics.est_commission_per_order_vnd,
    affiliate_url: defaultAffUrl,
    video_path: videoFilesByPlatform.tiktok,
    tiktok_caption: tiktokFullCaption,
    reels_pinned_comment: reelsPinnedComment,
    shorts_title: meta.youtube_shorts.seo_title
  });

  console.log(`\n✅ HOÀN TẤT STAGE 7! Gói SEO lưu tại: ${mdOutPath} & ${masterCsvPath}`);
}

const target = process.argv[2];
if (!target) {
  console.error('Cách dùng: node scripts/07_package_metadata.mjs <product_id>');
  process.exit(1);
}

runStage7(target).catch((err) => {
  console.error('[FATAL STAGE 7]:', err);
  process.exit(1);
});
