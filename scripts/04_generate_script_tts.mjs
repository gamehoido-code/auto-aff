import { Type } from '@google/genai';
import fs from 'fs/promises';
import path from 'path';
import 'dotenv/config';
import { synthesizeConsistentTTS, getAudioDurationSec, resolveVoiceSettings } from './lib/tts_engine.mjs';
import { createGeminiClient, hasValidGeminiKey } from './lib/gemini_pool.mjs';

if (!hasValidGeminiKey()) {
  console.error('[FATAL] Thiếu GEMINI_API_KEY hợp lệ trong .env hoặc Gemini Key Pool.');
  process.exit(1);
}

const ai = createGeminiClient();

async function mapWithConcurrency(items, limit, asyncFn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await asyncFn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

const scriptSchema = {
  type: Type.OBJECT,
  properties: {
    hook_variants: { type: Type.ARRAY, items: { type: Type.STRING } },
    selected_angle: { type: Type.STRING },
    shots: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          shot_id: { type: Type.INTEGER },
          beat: {
            type: Type.STRING,
            enum: ['HOOK_0_3S', 'PROBLEM_3_10S', 'SOLUTION_INTRO_10_18S', 'PROOF_DEMO_18_35S', 'HONEST_FLAW_35_48S', 'VALUE_RECAP_48_54S', 'CTA_54_60S']
          },
          voiceover_text: { type: Type.STRING },
          on_screen_text: { type: Type.STRING },
          visual_type: {
            type: Type.STRING,
            enum: ['BROLL_PAIN_SCENE', 'PRODUCT_HERO_LOCKED', 'PRODUCT_DETAIL_MACRO', 'REVIEW_PROOF_OVERLAY']
          },
          director_visual_note: { type: Type.STRING }
        },
        required: ['shot_id', 'beat', 'voiceover_text', 'on_screen_text', 'visual_type', 'director_visual_note']
      }
    }
  },
  required: ['hook_variants', 'selected_angle', 'shots']
};

async function runStage4(jobInput, voiceName = 'Aoede') {
  const jobFolder = jobInput.endsWith('.json')
    ? path.dirname(path.resolve(jobInput))
    : path.resolve('./jobs', jobInput);

  const rawData = JSON.parse(await fs.readFile(path.join(jobFolder, '01_raw.json'), 'utf-8'));
  const auditData = JSON.parse(await fs.readFile(path.join(jobFolder, '02_audit.json'), 'utf-8'));
  const complianceData = JSON.parse(await fs.readFile(path.join(jobFolder, '03_compliance.json'), 'utf-8'));

  const audioDir = path.join(jobFolder, 'assets', 'audio');
  await fs.mkdir(audioDir, { recursive: true });

  console.log(`>>> [Stage 4] Đang biên kịch 60s chuyển đổi cao cho: ${auditData.clean_name}`);

  const promptText = `
Bạn là KOC triệu view thực chiến trên TikTok Shop / Reels / Shorts và Đạo diễn nội dung chuyển đổi.
Hãy viết kịch bản video Affiliate dài 55-60 giây (tổng 135-155 từ tiếng Việt) cho sản phẩm sau:

- Tên sản phẩm (đọc tự nhiên): ${auditData.clean_name}
- Mức giá & tâm lý chốt đơn: ${rawData.price_min.toLocaleString('vi-VN')}đ (${auditData.pricing_psychology})
- Tệp khách hàng mục tiêu: ${auditData.target_persona}
- Công dụng cốt lõi: ${auditData.core_benefits.join(' | ')}
- Góc khuất (Điểm trừ thật để tăng uy tín): ${auditData.honest_flaw.flaw_statement}
- Cách lật ngược góc khuất: ${auditData.honest_flaw.reframe_for_koc}
- Mẫu CTA an toàn đa nền tảng: ${complianceData.platform_cta_rules.tiktok}

LUẬT BẮT BUỘC:
1. Chia kịch bản thành đúng 7 shots theo thứ tự beat: HOOK_0_3S -> PROBLEM_3_10S -> SOLUTION_INTRO_10_18S -> PROOF_DEMO_18_35S -> HONEST_FLAW_35_48S -> VALUE_RECAP_48_54S -> CTA_54_60S.
2. Tại beat HONEST_FLAW_35_48S, KOC phải thẳng thắn nêu điểm trừ ("Nói thật là điểm trừ duy nhất của em này là...") rồi chốt lại lý do vẫn đáng tiền ở tầm giá này.
3. TUYỆT ĐỐI KHÔNG dùng các từ cấm sau trong lời thoại và chữ trên màn hình: ${complianceData.forbidden_terms.join(', ')}.
`;

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-pro',
    contents: [{ text: promptText }],
    config: {
      responseMimeType: 'application/json',
      responseSchema: scriptSchema,
      temperature: 0.45
    }
  });

  const scriptData = JSON.parse(response.text);

  const forbiddenList = complianceData.forbidden_terms || [];
  for (const shot of scriptData.shots) {
    const lowerVo = shot.voiceover_text.toLowerCase();
    for (const term of forbiddenList) {
      if (lowerVo.includes(term.toLowerCase())) {
        const regex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        shot.voiceover_text = shot.voiceover_text.replace(regex, 'rất ổn');
      }
    }
  }

  const voiceSettings = resolveVoiceSettings(voiceName);
  console.log(`>>> [Stage 4] Đang tạo đồng thời 7 file giọng đọc TTS (${voiceSettings.voiceName}, accent=${voiceSettings.accent}, style=${voiceSettings.style}, temp=${voiceSettings.temperature}, pool=3)...`);
  await mapWithConcurrency(scriptData.shots, 3, async (shot) => {
    const fileName = `voice_shot_${String(shot.shot_id).padStart(2, '0')}.wav`;
    const wavPath = path.join(audioDir, fileName);
    await synthesizeConsistentTTS(ai, shot.voiceover_text, wavPath, voiceSettings);
    shot.audio_file = wavPath;
    shot.exact_duration_sec = await getAudioDurationSec(wavPath, shot.voiceover_text);
  });

  let cumulativeStartSec = 0;
  for (const shot of scriptData.shots) {
    shot.start_sec = +cumulativeStartSec.toFixed(3);
    cumulativeStartSec += shot.exact_duration_sec;
    console.log(`   - Shot ${shot.shot_id} [${shot.beat}]: ${shot.exact_duration_sec}s`);
  }

  const finalScriptOutput = {
    product_id: rawData.product_id,
    clean_name: auditData.clean_name,
    voice_name: voiceSettings.voiceName,
    tts_accent: voiceSettings.accent,
    tts_style: voiceSettings.style,
    total_duration_sec: +cumulativeStartSec.toFixed(3),
    ...scriptData
  };

  const outPath = path.join(jobFolder, '04_script_audio.json');
  await fs.writeFile(outPath, JSON.stringify(finalScriptOutput, null, 2), 'utf-8');

  console.log(`\n✅ HOÀN TẤT STAGE 4! Tổng thời lượng: ${finalScriptOutput.total_duration_sec}s`);
}

const target = process.argv[2];
const voiceArg = process.argv[3] || 'Aoede';

if (!target) {
  console.error('Cách dùng: node scripts/04_generate_script_tts.mjs <product_id> [voiceName]');
  process.exit(1);
}

runStage4(target, voiceArg).catch((err) => {
  console.error('[FATAL STAGE 4]:', err);
  process.exit(1);
});
