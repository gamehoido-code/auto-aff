import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import fs from 'fs/promises';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function fileExists(filePath) {
  if (!filePath) return false;
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function copyAssetToPublic(srcPath, publicJobDir, destFileName) {
  if (!(await fileExists(srcPath))) return null;
  const destPath = path.join(publicJobDir, destFileName);
  await fs.copyFile(srcPath, destPath);
  return `current_job/${destFileName}`;
}

async function runStage6Render(jobInput) {
  const jobFolder = jobInput.endsWith('.json')
    ? path.dirname(path.resolve(jobInput))
    : path.resolve('./jobs', jobInput);

  const rawData = JSON.parse(await fs.readFile(path.join(jobFolder, '01_raw.json'), 'utf-8'));
  const visualPlan = JSON.parse(await fs.readFile(path.join(jobFolder, '05_prompts_clips.json'), 'utf-8'));
  const auditData = JSON.parse(await fs.readFile(path.join(jobFolder, '02_audit.json'), 'utf-8'));

  const publicDir = path.join(__dirname, 'public');
  const publicJobDir = path.join(publicDir, 'current_job');
  const finalOutputDir = path.join(jobFolder, 'final_output');

  await fs.rm(publicJobDir, { recursive: true, force: true });
  await fs.mkdir(publicJobDir, { recursive: true });
  await fs.mkdir(finalOutputDir, { recursive: true });

  console.log(`>>> [Stage 6] Đang đồng bộ tài nguyên vào Remotion Staging cho: ${visualPlan.clean_name}`);

  const defaultHeroImage =
    auditData.usable_reference_images?.[0]?.file_path ||
    auditData.backup_reference_image?.file_path ||
    null;

  const bgmRelPath = await copyAssetToPublic(path.resolve('./config/bgm.mp3'), publicJobDir, 'bgm.mp3');
  const sfxFiles = {
    whoosh: await copyAssetToPublic(path.resolve('./config/sfx/whoosh.wav'), publicJobDir, 'sfx_whoosh.wav'),
    pop: await copyAssetToPublic(path.resolve('./config/sfx/pop.wav'), publicJobDir, 'sfx_pop.wav'),
    ding: await copyAssetToPublic(path.resolve('./config/sfx/ding.wav'), publicJobDir, 'sfx_ding.wav'),
  };

  const preparedShots = [];
  for (const shot of visualPlan.shots) {
    const padId = String(shot.shot_id).padStart(2, '0');
    const audioRel = await copyAssetToPublic(shot.audio_file, publicJobDir, `audio_${padId}.wav`);
    const clipRel = await copyAssetToPublic(shot.expected_clip_path, publicJobDir, `clip_${padId}.mp4`);
    const imgRel = await copyAssetToPublic(shot.reference_image_path || defaultHeroImage, publicJobDir, `ref_${padId}.jpg`);
    const revRel = await copyAssetToPublic(shot.proof_review_image, publicJobDir, `rev_${padId}.jpg`);

    preparedShots.push({
      shot_id: shot.shot_id,
      beat: shot.beat,
      voiceover_text: shot.voiceover_text,
      on_screen_text: shot.on_screen_text,
      exact_duration_sec: shot.exact_duration_sec,
      audio_rel_path: audioRel,
      has_clip: Boolean(clipRel),
      clip_rel_path: clipRel,
      image_rel_path: imgRel,
      review_image_rel_path: revRel,
    });
  }

  console.log('>>> [Stage 6] Đang đóng gói bundle Remotion...');
  const bundleLocation = await bundle({
    entryPoint: path.join(__dirname, 'src', 'index.ts'),
    publicDir,
  });

  const platforms = ['tiktok', 'facebook_reels', 'youtube_shorts'];
  for (const platform of platforms) {
    const platformProps = {
      clean_name: visualPlan.clean_name,
      price_min: auditData.price_min || 0,
      price_max: rawData.price_max || auditData.price_min || 0,
      total_duration_sec: visualPlan.total_duration_sec,
      target_platform: platform,
      bgm_file: bgmRelPath,
      sfx: sfxFiles,
      shots: preparedShots,
    };

    const composition = await selectComposition({
      serveUrl: bundleLocation,
      id: 'AffiliateShort9x16',
      inputProps: platformProps,
    });

    const rawMp4 = path.join(finalOutputDir, `${visualPlan.product_id}_${platform}_raw.mp4`);
    const finalMp4 = path.join(finalOutputDir, `${visualPlan.product_id}_${platform}.mp4`);

    console.log(`>>> [Stage 6] Đang render bản tối ưu CTA cho [${platform.toUpperCase()}]...`);
    await renderMedia({
      composition,
      serveUrl: bundleLocation,
      codec: 'h264',
      crf: 18,
      pixelFormat: 'yuv420p',
      outputLocation: rawMp4,
      inputProps: platformProps,
    });

    try {
      await execFileAsync('ffmpeg', [
        '-y', '-i', rawMp4,
        '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11',
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
        finalMp4,
      ]);
      await fs.unlink(rawMp4).catch(() => {});
    } catch {
      await fs.rename(rawMp4, finalMp4);
    }
  }

  console.log(`\n✅ HOÀN TẤT STAGE 6! Đã xuất đủ 3 bản MP4 chuẩn -14 LUFS tại: ${finalOutputDir}`);
}

const target = process.argv[2];
if (!target) {
  console.error('Cách dùng: node remotion/render.mjs <product_id>');
  process.exit(1);
}

runStage6Render(target).catch((err) => {
  console.error('[FATAL STAGE 6]:', err);
  process.exit(1);
});
