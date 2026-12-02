import fs from 'fs/promises';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const ACCENT_INSTRUCTIONS = {
  neutral: 'giọng tiếng Việt phổ thông chuẩn, phát âm tròn vành rõ chữ',
  northern: 'giọng Hà Nội chuẩn, phát âm rõ ràng, tự nhiên',
  southern: 'giọng Sài Gòn miền Nam chuẩn, thân thiện, phát âm rõ ràng'
};

export const STYLE_INSTRUCTIONS = {
  koc_steady: 'tốc độ nói ổn định vừa phải, cao độ trung bình nhất quán, nhấn nhá tự nhiên đúng dấu câu, không lên xuống giọng quá đà, giữ nguyên một chất giọng duy nhất',
  energetic: 'nhịp điệu tươi tắn, năng lượng tích cực ổn định, rõ ràng từng chữ, giữ nguyên một chất giọng duy nhất',
  calm: 'tốc độ chậm rãi vừa phải, điềm tĩnh, đáng tin cậy, giữ nguyên một chất giọng duy nhất'
};

export function resolveVoiceSettings(requestedVoice = 'Aoede', overrides = {}) {
  const lockedVoice = (process.env.TTS_VOICE_LOCK || '').trim();
  const voiceName = lockedVoice || overrides.voiceName || requestedVoice || 'Aoede';
  const accent = overrides.accent || process.env.TTS_ACCENT || 'neutral';
  const style = overrides.style || process.env.TTS_STYLE_PRESET || 'koc_steady';
  const parsedTemp = parseFloat(process.env.TTS_TEMPERATURE || '0.15');
  const temperature = Number.isFinite(parsedTemp) ? Math.max(0, Math.min(1, parsedTemp)) : 0.15;

  return {
    voiceName,
    isLocked: Boolean(lockedVoice),
    accent,
    style,
    temperature,
    seed: 424242
  };
}

export function wrapPcmToWav(pcmBuffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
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

export async function normalizeVocalWav(wavPath) {
  const tmpPath = `${wavPath}.norm.wav`;
  const filterChain = [
    'highpass=f=85',
    'silenceremove=start_periods=1:start_duration=0.05:start_threshold=-45dB:stop_periods=-1:stop_duration=0.15:stop_threshold=-45dB',
    'acompressor=threshold=-20dB:ratio=3:attack=10:release=120',
    'loudnorm=I=-16:TP=-1.5:LRA=7',
    'aresample=24000'
  ].join(',');

  try {
    await execFileAsync('ffmpeg', [
      '-y', '-i', wavPath,
      '-af', filterChain,
      '-ac', '1',
      '-ar', '24000',
      '-c:a', 'pcm_s16le',
      tmpPath
    ]);
    await fs.rename(tmpPath, wavPath);
  } catch {
    await fs.unlink(tmpPath).catch(() => {});
  }
}

export async function getAudioDurationSec(wavPath, fallbackText = '') {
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
    // Fallback below
  }
  const words = (fallbackText || '').trim().split(/\s+/).filter(Boolean).length;
  return +(words / 3.4 + 0.4).toFixed(2);
}

function buildAnchoredPrompt(text, accent, style) {
  const accentRule = ACCENT_INSTRUCTIONS[accent] || ACCENT_INSTRUCTIONS.neutral;
  const styleRule = STYLE_INSTRUCTIONS[style] || STYLE_INSTRUCTIONS.koc_steady;
  return `Hãy đọc nguyên văn đoạn lời thoại sau bằng ${accentRule}, ${styleRule}. Không thêm bớt từ, không đọc phần hướng dẫn:\n\n"${text}"`;
}

export async function synthesizeConsistentTTS(ai, text, outWavPath, options = {}) {
  const settings = resolveVoiceSettings(options.voiceName, options);
  const prompt = buildAnchoredPrompt(text, settings.accent, settings.style);

  let response;
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const config = {
        responseModalities: ['AUDIO'],
        temperature: settings.temperature,
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: settings.voiceName }
          }
        }
      };
      if (attempt === 1) config.seed = settings.seed;

      response = await ai.models.generateContent({
        model: 'gemini-2.5-flash-preview-tts',
        contents: [{ parts: [{ text: prompt }] }],
        config
      });
      if (response?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data) break;
    } catch (err) {
      lastErr = err;
    }
  }

  const inlineAudio = response?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inlineAudio?.data) {
    throw lastErr || new Error(`Không nhận được dữ liệu âm thanh TTS cho đoạn: "${text.slice(0, 30)}..."`);
  }

  const rawBuffer = Buffer.from(inlineAudio.data, 'base64');
  const mime = inlineAudio.mimeType || '';
  const wavBuffer = mime.includes('wav') ? rawBuffer : wrapPcmToWav(rawBuffer, 24000, 1, 16);
  await fs.mkdir(path.dirname(outWavPath), { recursive: true });
  await fs.writeFile(outWavPath, wavBuffer);
  await normalizeVocalWav(outWavPath);

  return settings;
}
