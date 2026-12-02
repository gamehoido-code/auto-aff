import fs from 'fs/promises';
import path from 'path';

const SFX_DIR = path.resolve('./config/sfx');

function writeWav(samplesFloat32, sampleRate = 44100) {
  const numSamples = samplesFloat32.length;
  const pcmBuffer = Buffer.alloc(numSamples * 2);
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samplesFloat32[i]));
    pcmBuffer.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);
  return Buffer.concat([header, pcmBuffer]);
}

async function generateSfxPack() {
  await fs.mkdir(SFX_DIR, { recursive: true });
  const sr = 44100;

  // 1. WHOOSH (0.35s)
  const whooshLen = Math.floor(sr * 0.35);
  const whoosh = new Float32Array(whooshLen);
  let lp = 0;
  for (let i = 0; i < whooshLen; i++) {
    const t = i / whooshLen;
    const env = Math.sin(Math.PI * t);
    const white = Math.random() * 2 - 1;
    lp += (0.05 + 0.25 * env) * (white - lp);
    whoosh[i] = lp * env * 0.7;
  }
  await fs.writeFile(path.join(SFX_DIR, 'whoosh.wav'), writeWav(whoosh, sr));

  // 2. POP (0.14s)
  const popLen = Math.floor(sr * 0.14);
  const pop = new Float32Array(popLen);
  for (let i = 0; i < popLen; i++) {
    const t = i / sr;
    const env = Math.exp(-t * 32);
    const freq = 320 + 950 * (i / popLen);
    pop[i] = Math.sin(2 * Math.PI * freq * t) * env * 0.65;
  }
  await fs.writeFile(path.join(SFX_DIR, 'pop.wav'), writeWav(pop, sr));

  // 3. DING (0.45s)
  const dingLen = Math.floor(sr * 0.45);
  const ding = new Float32Array(dingLen);
  for (let i = 0; i < dingLen; i++) {
    const t = i / sr;
    const env = Math.exp(-t * 7);
    const tone = Math.sin(2 * Math.PI * 1318.5 * t) + 0.4 * Math.sin(2 * Math.PI * 2637 * t);
    ding[i] = tone * env * 0.45;
  }
  await fs.writeFile(path.join(SFX_DIR, 'ding.wav'), writeWav(ding, sr));

  console.log(`✅ Đã khởi tạo bộ âm thanh SFX (whoosh.wav, pop.wav, ding.wav) tại: ${SFX_DIR}`);
}

generateSfxPack();
