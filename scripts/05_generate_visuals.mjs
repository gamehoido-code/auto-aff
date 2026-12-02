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

async function cleanBannerFromImage(inputImagePath, outputCleanPath) {
  console.log(`>>> [Stage 5] Đang dùng AI tẩy chữ banner sạch cho: ${path.basename(inputImagePath)}`);
  const imgBuffer = await sharp(inputImagePath)
    .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 90 })
    .toBuffer();

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash-image',
    contents: [
      { inlineData: { data: imgBuffer.toString('base64'), mimeType: 'image/jpeg' } },
      {
        text: 'Remove all promotional text overlays, discount badges, Chinese/Vietnamese watermark letters, red frames, and price stickers from this product photo. Keep the physical product itself, its shape, color, texture, and brand logo 100% unchanged on a clean minimalist studio table background.'
      }
    ],
    config: { responseModalities: ['IMAGE'] }
  });

  const imgPart = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
  if (!imgPart?.inlineData?.data) {
    await fs.copyFile(inputImagePath, outputCleanPath);
    return outputCleanPath;
  }

  await fs.writeFile(outputCleanPath, Buffer.from(imgPart.inlineData.data, 'base64'));
  return outputCleanPath;
}

const visualPlanSchema = {
  type: Type.OBJECT,
  properties: {
    shot_prompts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          shot_id: { type: Type.INTEGER },
          reference_slot: { type: Type.INTEGER },
          camera_movement: { type: Type.STRING },
          environment_vfx: { type: Type.STRING },
          image_generation_prompt_9x16: { type: Type.STRING },
          veo_video_prompt_9x16: { type: Type.STRING },
          negative_prompt: { type: Type.STRING }
        },
        required: [
          'shot_id',
          'reference_slot',
          'camera_movement',
          'environment_vfx',
          'image_generation_prompt_9x16',
          'veo_video_prompt_9x16',
          'negative_prompt'
        ]
      }
    }
  },
  required: ['shot_prompts']
};

async function buildQaBoardHtml(jobFolder, scriptData, visualPlan) {
  const rowsHtml = visualPlan.shots
    .map((s) => {
      const refRel = s.reference_image_path
        ? path.relative(jobFolder, s.reference_image_path).replace(/\\/g, '/')
        : null;
      const revRel = s.proof_review_image
        ? path.relative(jobFolder, s.proof_review_image).replace(/\\/g, '/')
        : null;

      return `
      <div class="card">
        <div class="meta">
          <span class="badge">Shot #${s.shot_id} • ${s.beat}</span>
          <span class="dur">${s.exact_duration_sec}s (${s.visual_type})</span>
        </div>
        <div class="grid">
          <div class="thumb">
            ${refRel ? `<img src="${refRel}" alt="Reference" /><small>Reference Image (Khóa chủ thể)</small>` : `<div class="placeholder">B-Roll Scene (Sinh ảnh mới 9:16)</div>`}
            ${revRel ? `<img src="${revRel}" class="pip" alt="Review Proof" /><small>Ảnh Review thật (Chèn PiP)</small>` : ''}
          </div>
          <div class="details">
            <p class="vo"><strong>Voiceover:</strong> "${s.voiceover_text}"</p>
            <p class="ons"><strong>On-screen Hook/Sub:</strong> <code>${s.on_screen_text}</code></p>
            <label>Veo 3.1 / Google Flow Prompt (9:16):</label>
            <textarea readonly onclick="this.select();document.execCommand('copy')">${s.veo_video_prompt_9x16}</textarea>
          </div>
        </div>
      </div>`;
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>QA Board - ${scriptData.clean_name}</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f1115; color: #e4e4e7; padding: 24px; max-width: 1100px; margin: auto; }
    h1 { color: #FF6722; margin-bottom: 4px; }
    .sub { color: #a1a1aa; margin-bottom: 24px; }
    .card { background: #18181b; border: 1px solid #27272a; border-radius: 12px; padding: 16px; margin-bottom: 16px; }
    .meta { display: flex; justify-content: space-between; margin-bottom: 12px; }
    .badge { background: #FF672222; color: #FF6722; padding: 4px 10px; border-radius: 6px; font-weight: 600; font-size: 13px; }
    .dur { color: #a1a1aa; font-size: 13px; }
    .grid { display: grid; grid-template-columns: 220px 1fr; gap: 16px; }
    .thumb img { width: 100%; border-radius: 8px; border: 1px solid #3f3f46; display: block; }
    .thumb img.pip { margin-top: 8px; border-color: #22c55e; }
    .thumb small { display: block; color: #a1a1aa; font-size: 11px; margin-top: 4px; }
    .placeholder { height: 180px; background: #27272a; border-radius: 8px; display: flex; align-items: center; justify-content: center; text-align: center; padding: 12px; font-size: 13px; color: #a1a1aa; }
    .vo { margin-top: 0; font-size: 15px; line-height: 1.5; }
    .ons code { background: #27272a; padding: 3px 8px; border-radius: 4px; color: #fb923c; }
    label { display: block; font-size: 12px; color: #a1a1aa; margin: 10px 0 4px; }
    textarea { width: 100%; height: 92px; background: #09090b; color: #d4d4d8; border: 1px solid #3f3f46; border-radius: 8px; padding: 10px; font-family: monospace; font-size: 12px; resize: vertical; }
  </style>
</head>
<body>
  <h1>Static & Prompt QA Board — ${scriptData.clean_name}</h1>
  <div class="sub">Tổng thời lượng: ${scriptData.total_duration_sec}s | Click vào ô Prompt để copy đưa vào Google Flow (Veo 3.1)</div>
  ${rowsHtml}
</body>
</html>`;

  const htmlPath = path.join(jobFolder, 'qa_board.html');
  await fs.writeFile(htmlPath, html, 'utf-8');
  return htmlPath;
}

async function runStage5(jobInput) {
  const jobFolder = jobInput.endsWith('.json')
    ? path.dirname(path.resolve(jobInput))
    : path.resolve('./jobs', jobInput);

  const rawData = JSON.parse(await fs.readFile(path.join(jobFolder, '01_raw.json'), 'utf-8'));
  const auditData = JSON.parse(await fs.readFile(path.join(jobFolder, '02_audit.json'), 'utf-8'));
  const complianceData = JSON.parse(await fs.readFile(path.join(jobFolder, '03_compliance.json'), 'utf-8'));
  const scriptData = JSON.parse(await fs.readFile(path.join(jobFolder, '04_script_audio.json'), 'utf-8'));

  const clipsDir = path.join(jobFolder, 'assets', 'clips');
  const cleanRefDir = path.join(jobFolder, 'assets', 'clean_refs');
  await fs.mkdir(clipsDir, { recursive: true });
  await fs.mkdir(cleanRefDir, { recursive: true });

  let referencePool = [...(complianceData.visual_gate?.selected_references || [])];

  if (complianceData.visual_gate?.strategy === 'OUTPAINT_CLEANUP_FIRST' && referencePool.length > 0) {
    const cleanedPath = path.join(cleanRefDir, 'clean_ref_01.jpg');
    await cleanBannerFromImage(referencePool[0].file_path, cleanedPath);
    referencePool[0] = {
      ...referencePool[0],
      file_path: cleanedPath,
      category: 'CLEAN_HERO',
      clutter_score: 0
    };
  }

  console.log(`>>> [Stage 5] Đang sinh bộ Prompt tiếng Anh khóa chủ thể cho ${scriptData.shots.length} phân cảnh...`);

  const refCatalogText = referencePool
    .map((r, i) => `REF_${i + 1}: [${r.category}] Góc chụp: ${r.camera_angle} | Ghi chú Veo: ${r.veo_usability_note}`)
    .join('\n');

  const shotsSummaryText = scriptData.shots
    .map(
      (s) =>
        `Shot ${s.shot_id} (${s.beat} | ${s.exact_duration_sec}s | Loại: ${s.visual_type}):\n  - Thoại: "${s.voiceover_text}"\n  - Ý đồ hình ảnh: ${s.director_visual_note}`
    )
    .join('\n\n');

  const promptText = `
Bạn là Đạo diễn Hình ảnh AI chuyên trị Google Flow (Veo 3.1 & Omni 1.1 Flash) cho video TikTok Affiliate chuyển đổi cao (tỷ lệ dọc 9:16).

SẢN PHẨM: ${auditData.clean_name}
TỆP KHÁCH HÀNG: ${auditData.target_persona}

KHO ẢNH THAM CHIẾU SẠCH ĐÃ KHÓA (REFERENCE IMAGES):
${refCatalogText || 'Không có ảnh tham chiếu, hãy sinh cảnh B-roll thực tế.'}

DANH SÁCH PHÂN CẢNH CẦN VIẾT PROMPT:
${shotsSummaryText}

3 LUẬT BẮT BUỘC CHỐNG BIẾN DẠNG SẢN PHẨM (ANTI-MORPHING):
1. Với các cảnh dùng ảnh tham chiếu (PRODUCT_HERO_LOCKED, PRODUCT_DETAIL_MACRO, REVIEW_PROOF_OVERLAY):
   - Chọn reference_slot phù hợp nhất (1 đến ${referencePool.length}).
   - CHỈ CHO PHÉP CAMERA DI CHUYỂN (slow macro push-in, subtle 5-degree orbit, gentle vertical tilt).
   - BẮT BUỘC giữ sản phẩm đứng im tuyệt đối: "product remains 100% static and rigid on the surface, zero morphing, preserve exact geometry, material, buttons, and printed text of the reference image".
   - Tạo độ sống động bằng hiệu ứng môi trường (VFX): "natural morning window light rays, subtle floating dust particles, soft background bokeh, shot on iPhone 14 Pro Max, 9:16 vertical aspect ratio".
2. Với cảnh nỗi đau (BROLL_PAIN_SCENE):
   - Đặt reference_slot = 0.
   - Viết prompt chân thực bối cảnh đời sống Việt Nam (góc bàn làm việc, phòng trọ, ánh sáng phòng tự nhiên).
`;

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-pro',
    contents: [{ text: promptText }],
    config: {
      responseMimeType: 'application/json',
      responseSchema: visualPlanSchema,
      temperature: 0.25
    }
  });

  const generatedPrompts = JSON.parse(response.text);
  const reviewImages = rawData.local_assets?.review_images || [];

  const mergedShots = scriptData.shots.map((shot, idx) => {
    const promptObj =
      generatedPrompts.shot_prompts.find((p) => p.shot_id === shot.shot_id) ||
      generatedPrompts.shot_prompts[idx];

    const refIdx = (promptObj?.reference_slot || 0) - 1;
    const assignedRef = refIdx >= 0 && referencePool[refIdx] ? referencePool[refIdx].file_path : null;

    let proofReviewImg = null;
    if (
      (shot.visual_type === 'REVIEW_PROOF_OVERLAY' || shot.beat === 'HONEST_FLAW_35_48S') &&
      reviewImages.length > 0
    ) {
      proofReviewImg = reviewImages[idx % reviewImages.length].file;
    }

    return {
      ...shot,
      reference_image_path: assignedRef,
      proof_review_image: proofReviewImg,
      expected_clip_path: path.join(clipsDir, `clip_shot_${String(shot.shot_id).padStart(2, '0')}.mp4`),
      ...promptObj
    };
  });

  const finalVisualPlan = {
    product_id: rawData.product_id,
    clean_name: auditData.clean_name,
    aspect_ratio: '9:16',
    resolution: '1080x1920',
    fps: 30,
    total_duration_sec: scriptData.total_duration_sec,
    shots: mergedShots
  };

  const outJsonPath = path.join(jobFolder, '05_prompts_clips.json');
  await fs.writeFile(outJsonPath, JSON.stringify(finalVisualPlan, null, 2), 'utf-8');
  await buildQaBoardHtml(jobFolder, scriptData, finalVisualPlan);

  console.log(`\n✅ HOÀN TẤT STAGE 5! Lưu tại: ${outJsonPath}`);
}

const target = process.argv[2];
if (!target) {
  console.error('Cách dùng: node scripts/05_generate_visuals.mjs <product_id>');
  process.exit(1);
}

runStage5(target).catch((err) => {
  console.error('[FATAL STAGE 5]:', err);
  process.exit(1);
});
