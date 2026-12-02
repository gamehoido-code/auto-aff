import { Type } from '@google/genai';
import fs from 'fs/promises';
import path from 'path';
import { execFile, spawn, spawnSync } from 'child_process';
import { promisify } from 'util';
import 'dotenv/config';
import { createGeminiClient, hasValidGeminiKey } from './lib/gemini_pool.mjs';

const execFileAsync = promisify(execFile);

if (!hasValidGeminiKey()) {
  console.error('[FATAL] Thiếu GEMINI_API_KEY hợp lệ trong .env hoặc Gemini Key Pool.');
  process.exit(1);
}

const ai = createGeminiClient();
const JOBS_DIR = path.resolve('./jobs');
const MASTER_CSV_PATH = path.join(JOBS_DIR, 'master_publish_schedule.csv');

const VARIANT_PRESETS = [
  {
    suffix: 'v2',
    voiceName: 'Kore',
    angleDirective:
      'GÓC KHAI THÁC PHẢN BIỆN & BÓC SỰ THẬT (Contrarian / Myth-Busting): Mở đầu 0-3s bằng việc đánh thẳng vào một sai lầm phổ biến của người mua hoặc sự hoài nghi, chứng minh bằng trải nghiệm thực tế và góc khuất.'
  },
  {
    suffix: 'v3',
    voiceName: 'Fenrir',
    angleDirective:
      'GÓC KHAI THÁC TÌNH HUỐNG CẤP BÁCH & SO SÁNH GIÁ TRỊ (Pain-Urgency & Value Anchor): Mở đầu 0-3s bằng một tình huống ức chế hằng ngày ai cũng gặp phải, so sánh chi phí bỏ ra chỉ bằng một bữa ăn/ly nước.'
  }
];

function parseCsvRfc4180(rawContent) {
  const cleanText = rawContent.replace(/^\uFEFF/, '');
  const rows = [];
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const char = cleanText[i];
    const nextChar = cleanText[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
    } else {
      if (char === '"') inQuotes = true;
      else if (char === ',') {
        currentRow.push(currentField);
        currentField = '';
      } else if (char === '\r' && nextChar === '\n') {
        currentRow.push(currentField);
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
        i++;
      } else if (char === '\n') {
        currentRow.push(currentField);
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
      } else {
        currentField += char;
      }
    }
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }
  return rows;
}

function serializeCsvRfc4180(rows) {
  const lines = rows.map((row) =>
    row
      .map((val) => {
        const str = String(val ?? '');
        if (str.includes(',') || str.includes('"') || str.includes('\n')) {
          return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
      })
      .join(',')
  );
  return '\uFEFF' + lines.join('\n') + '\n';
}

function wrapPcmToWav(pcmBuffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

async function getAudioDurationSec(wavPath, fallbackText) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      wavPath
    ]);
    const parsed = parseFloat(stdout.trim());
    if (!Number.isNaN(parsed) && parsed > 0) return +parsed.toFixed(3);
  } catch {
    // Fallback
  }
  const words = fallbackText.trim().split(/\s+/).length;
  return +(words / 3.4 + 0.4).toFixed(2);
}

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

async function synthesizeVietnameseTTS(text, outWavPath, voiceName) {
  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash-preview-tts',
    contents: [{ parts: [{ text: `Đọc lời thoại review sản phẩm bằng tiếng Việt tự nhiên, cuốn hút như KOC TikTok:\n\n"${text}"` }] }],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } }
    }
  });

  const inlineAudio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inlineAudio?.data) throw new Error(`Không nhận được âm thanh TTS cho: "${text.slice(0, 30)}..."`);

  const rawBuffer = Buffer.from(inlineAudio.data, 'base64');
  const mime = inlineAudio.mimeType || '';
  const finalBuffer = mime.includes('wav') ? rawBuffer : wrapPcmToWav(rawBuffer, 24000, 1, 16);
  await fs.writeFile(outWavPath, finalBuffer);
}

function runNodeStep(scriptRelPath, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve(scriptRelPath), ...args], { stdio: 'inherit' });
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Script ${scriptRelPath} thoát với mã lỗi ${code}`));
    });
    child.on('error', reject);
  });
}

async function cloneBaseJobAssets(sourceJobDir, variantJobDir, sourceId, variantId) {
  await fs.mkdir(path.join(variantJobDir, 'assets', 'audio'), { recursive: true });
  await fs.mkdir(path.join(variantJobDir, 'final_output'), { recursive: true });

  for (const sub of ['raw_images', 'review_images', 'clean_refs', 'clips']) {
    const srcSub = path.join(sourceJobDir, 'assets', sub);
    const destSub = path.join(variantJobDir, 'assets', sub);
    try {
      await fs.access(srcSub);
      await fs.cp(srcSub, destSub, { recursive: true });
    } catch {
      // Optional
    }
  }

  for (const jsonFile of ['01_raw.json', '02_audit.json', '03_compliance.json']) {
    const srcJsonPath = path.join(sourceJobDir, jsonFile);
    const destJsonPath = path.join(variantJobDir, jsonFile);
    let rawText = await fs.readFile(srcJsonPath, 'utf-8');
    rawText = rawText.split(sourceId).join(variantId);
    await fs.writeFile(destJsonPath, rawText, 'utf-8');
  }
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

async function buildVariantScriptAndAudio(variantJobDir, variantId, preset, originalScriptData, winnerChannel) {
  const rawData = JSON.parse(await fs.readFile(path.join(variantJobDir, '01_raw.json'), 'utf-8'));
  const auditData = JSON.parse(await fs.readFile(path.join(variantJobDir, '02_audit.json'), 'utf-8'));
  const complianceData = JSON.parse(await fs.readFile(path.join(variantJobDir, '03_compliance.json'), 'utf-8'));

  const previousHooksText = (originalScriptData?.hook_variants || [originalScriptData?.shots?.[0]?.voiceover_text || ''])
    .filter(Boolean)
    .map((h) => `- "${h}"`)
    .join('\n');

  const promptText = `
Bạn là KOC triệu view thực chiến. Sản phẩm này ĐÃ RA ĐƠN TỐT trên kênh ${winnerChannel}.
Hãy viết một BIẾN THỂ KỊCH BẢN MỚI (55-60 giây, 135-155 từ tiếng Việt) KHÔNG ĐƯỢC TRÙNG LẶP góc tiếp cận của video cũ.

- Tên sạch: ${auditData.clean_name}
- Giá bán: ${rawData.price_min.toLocaleString('vi-VN')}đ (${auditData.pricing_psychology})
- Tệp khách hàng: ${auditData.target_persona}
- Công dụng cốt lõi: ${auditData.core_benefits.join(' | ')}
- Góc khuất thực tế: ${auditData.honest_flaw.flaw_statement} -> ${auditData.honest_flaw.reframe_for_koc}

ĐỊNH HƯỚNG GÓC HOOK BẮT BUỘC:
${preset.angleDirective}

CÁC HOOK CŨ ĐÃ DÙNG (CẤM LẶP LẠI):
${previousHooksText}

Từ cấm tuyệt đối: ${complianceData.forbidden_terms.join(', ')}.
`;

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-pro',
    contents: [{ text: promptText }],
    config: {
      responseMimeType: 'application/json',
      responseSchema: scriptSchema,
      temperature: 0.65
    }
  });

  const scriptData = JSON.parse(response.text);

  const forbiddenList = complianceData.forbidden_terms || [];
  for (const shot of scriptData.shots) {
    for (const term of forbiddenList) {
      if (shot.voiceover_text.toLowerCase().includes(term.toLowerCase())) {
        const regex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        shot.voiceover_text = shot.voiceover_text.replace(regex, 'rất ổn');
      }
    }
  }

  const audioDir = path.join(variantJobDir, 'assets', 'audio');
  await mapWithConcurrency(scriptData.shots, 3, async (shot) => {
    const fileName = `voice_shot_${String(shot.shot_id).padStart(2, '0')}.wav`;
    const wavPath = path.join(audioDir, fileName);
    await synthesizeVietnameseTTS(shot.voiceover_text, wavPath, preset.voiceName);
    shot.audio_file = wavPath;
    shot.exact_duration_sec = await getAudioDurationSec(wavPath, shot.voiceover_text);
  });

  let cumulativeStartSec = 0;
  for (const shot of scriptData.shots) {
    shot.start_sec = +cumulativeStartSec.toFixed(3);
    cumulativeStartSec += shot.exact_duration_sec;
  }

  const finalScriptOutput = {
    product_id: variantId,
    parent_product_id: rawData.product_id,
    clean_name: auditData.clean_name,
    voice_name: preset.voiceName,
    total_duration_sec: +cumulativeStartSec.toFixed(3),
    ...scriptData
  };

  await fs.writeFile(
    path.join(variantJobDir, '04_script_audio.json'),
    JSON.stringify(finalScriptOutput, null, 2),
    'utf-8'
  );
}

async function runStage10ScaleWinners(autoPublishMode = null) {
  try {
    await fs.access(MASTER_CSV_PATH);
  } catch {
    console.log('>>> Chưa có file master_publish_schedule.csv.');
    return;
  }

  const csvRaw = await fs.readFile(MASTER_CSV_PATH, 'utf-8');
  const rows = parseCsvRfc4180(csvRaw);
  if (rows.length < 2) return;

  const headers = rows[0];
  const idxProductId = headers.indexOf('Product_ID');
  const idxCleanName = headers.indexOf('Clean_Name');
  const idxStatus = headers.indexOf('Status');
  const idxWinnerChannel = headers.indexOf('Winner_Channel');

  const existingIds = new Set(rows.slice(1).map((r) => (r[idxProductId] || '').trim()));

  const winningRows = [];
  for (let r = 1; r < rows.length; r++) {
    const prodId = (rows[r][idxProductId] || '').trim();
    const status = (rows[r][idxStatus] || '').trim();
    if (status === 'WINNING_CONVERTING' && !/_v\d+$/.test(prodId)) {
      winningRows.push({
        rowIndex: r,
        prodId,
        cleanName: rows[r][idxCleanName] || prodId,
        winnerChannel: rows[r][idxWinnerChannel] || 'ALL'
      });
    }
  }

  if (winningRows.length === 0) {
    console.log('>>> Không có sản phẩm nào ở trạng thái WINNING_CONVERTING cần nhân bản hôm nay.');
    return;
  }

  for (const item of winningRows) {
    const sourceJobDir = path.join(JOBS_DIR, item.prodId);
    let originalScript = null;
    try {
      originalScript = JSON.parse(await fs.readFile(path.join(sourceJobDir, '04_script_audio.json'), 'utf-8'));
    } catch {
      continue;
    }

    for (const preset of VARIANT_PRESETS) {
      const variantId = `${item.prodId}_${preset.suffix}`;
      if (existingIds.has(variantId)) continue;

      const variantJobDir = path.join(JOBS_DIR, variantId);
      await cloneBaseJobAssets(sourceJobDir, variantJobDir, item.prodId, variantId);
      await buildVariantScriptAndAudio(variantJobDir, variantId, preset, originalScript, item.winnerChannel);

      await Promise.all([
        runNodeStep('scripts/05_generate_visuals.mjs', [variantId]),
        runNodeStep('scripts/07_package_metadata.mjs', [variantId])
      ]);

      await runNodeStep('remotion/render.mjs', [variantId]);

      if (autoPublishMode) {
        await runNodeStep('scripts/08_auto_publish.mjs', [variantId, '--mode', autoPublishMode]);
      }

      existingIds.add(variantId);
    }

    const updatedCsvRaw = await fs.readFile(MASTER_CSV_PATH, 'utf-8');
    const updatedRows = parseCsvRfc4180(updatedCsvRaw);
    if (updatedRows[item.rowIndex]) {
      updatedRows[item.rowIndex][idxStatus] = 'WINNING_SCALED';
      await fs.writeFile(MASTER_CSV_PATH, serializeCsvRfc4180(updatedRows), 'utf-8');
    }
  }

  if (process.env.GOOGLE_SHEET_ID) {
    spawnSync(process.execPath, [path.resolve('scripts/11_google_sheets_sync.mjs'), '--push-stats'], { stdio: 'inherit' });
  }

  console.log(`\n🎉 HOÀN TẤT STAGE 10!`);
}

const args = process.argv.slice(2);
const modeIdx = args.indexOf('--publish-mode');
const publishMode = modeIdx !== -1 && args[modeIdx + 1] ? args[modeIdx + 1] : null;

runStage10ScaleWinners(publishMode).catch((err) => {
  console.error('[FATAL STAGE 10]:', err.message);
  process.exit(1);
});
