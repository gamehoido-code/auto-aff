import { spawn, execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import path from 'path';
import 'dotenv/config';
import { hasValidGeminiKey } from './scripts/lib/gemini_pool.mjs';

const execFileAsync = promisify(execFile);
const JOBS_DIR = path.resolve('./jobs');
const PROFILES_BASE = path.resolve('./config/profiles');

function runNodeScript(scriptRelPath, args = []) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    console.log(`\n┌──────────────────────────────────────────────────────────────────`);
    console.log(`│ ▶ [EXEC] node ${scriptRelPath} ${args.join(' ')}`);
    console.log(`└──────────────────────────────────────────────────────────────────`);

    const child = spawn(process.execPath, [path.resolve(scriptRelPath), ...args], {
      stdio: 'inherit'
    });

    child.on('close', (code) => {
      const sec = ((Date.now() - t0) / 1000).toFixed(1);
      if (code === 0) {
        console.log(`✔ [DONE] ${scriptRelPath} (${sec}s)`);
        resolve();
      } else {
        reject(new Error(`${scriptRelPath} thất bại với mã lỗi ${code}`));
      }
    });
    child.on('error', reject);
  });
}

async function fileExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function preflightCheck() {
  if (!hasValidGeminiKey()) {
    throw new Error('Thiếu GEMINI_API_KEY hợp lệ trong .env hoặc Gemini Key Pool. Hãy cấu hình trước khi chạy.');
  }

  for (const bin of ['ffmpeg', 'ffprobe']) {
    try {
      await execFileAsync(bin, ['-version']);
    } catch {
      throw new Error(`Không tìm thấy "${bin}" trong biến môi trường PATH. Hãy cài đặt FFmpeg trên Windows.`);
    }
  }

  await fs.mkdir(JOBS_DIR, { recursive: true });
  for (const p of ['ecom', 'google', 'tiktok']) {
    await fs.mkdir(path.join(PROFILES_BASE, p), { recursive: true });
  }
}

async function runSetupAndLogin() {
  await preflightCheck();
  await runNodeScript('scripts/init_sfx_pack.mjs');

  console.log('\n=== BƯỚC 1/3: ĐĂNG NHẬP CỔNG AFFILIATE & SÀN TMĐT (SHOPEE / LAZADA / TIKTOK CREATOR) ===');
  await runNodeScript('scripts/00_generate_aff_links.mjs', ['--login']);

  console.log('\n=== BƯỚC 2/3: ĐĂNG NHẬP GOOGLE FLOW (VEO 3.1) & YOUTUBE STUDIO ===');
  await runNodeScript('scripts/05b_auto_google_flow.mjs', ['--login']);

  console.log('\n=== BƯỚC 3/3: ĐĂNG NHẬP TIKTOK STUDIO ===');
  await runNodeScript('scripts/08_auto_publish.mjs', ['--login']);

  if (process.env.GOOGLE_SHEET_ID) {
    console.log('\n=== KHỞI TẠO 15 CỘT HEADER TRÊN GOOGLE SHEETS ===');
    await runNodeScript('scripts/11_google_sheets_sync.mjs', ['--init-headers']);
  }

  console.log('\n✅ HOÀN TẤT THIẾT LẬP HỆ THỐNG! Tất cả cookie đã được lưu cứng vào ./config/profiles/.');
}

async function detectLatestJobId(beforeSet) {
  const entries = await fs.readdir(JOBS_DIR, { withFileTypes: true });
  const folders = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const newlyCreated = folders.filter((name) => !beforeSet.has(name));
  if (newlyCreated.length > 0) return newlyCreated[0];

  let latestId = null;
  let latestMtime = 0;
  for (const id of folders) {
    const rawPath = path.join(JOBS_DIR, id, '01_raw.json');
    if (await fileExists(rawPath)) {
      const stat = await fs.stat(rawPath);
      if (stat.mtimeMs > latestMtime) {
        latestMtime = stat.mtimeMs;
        latestId = id;
      }
    }
  }
  return latestId;
}

async function executeFullProductPipeline(productUrl, opts) {
  const startAll = Date.now();
  let productId = opts.resumeId || null;

  if (!productId) {
    let affUrl = opts.customAffUrl || '';
    let linksByChannel = {};

    if (!opts.skipAffGen) {
      await runNodeScript('scripts/00_generate_aff_links.mjs', [productUrl]);
      const manifestPath = path.join(JOBS_DIR, '00_aff_links.json');
      if (await fileExists(manifestPath)) {
        const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8'));
        const item = manifest.items?.[0];
        if (item) {
          affUrl = affUrl || item.default_affiliate_url;
          linksByChannel = item.links_by_channel || {};
        }
      }
    }

    const existingEntries = await fs.readdir(JOBS_DIR, { withFileTypes: true });
    const beforeSet = new Set(existingEntries.filter((e) => e.isDirectory()).map((e) => e.name));

    await runNodeScript('scripts/01_ingest_product.mjs', [productUrl, affUrl]);
    productId = await detectLatestJobId(beforeSet);
    if (!productId) throw new Error('Không xác định được Product_ID sau Stage 1.');

    if (Object.keys(linksByChannel).length > 0) {
      const rawPath = path.join(JOBS_DIR, productId, '01_raw.json');
      const rawJson = JSON.parse(await fs.readFile(rawPath, 'utf-8'));
      rawJson.links_by_channel = linksByChannel;
      await fs.writeFile(rawPath, JSON.stringify(rawJson, null, 2), 'utf-8');
    }
  }

  const jobDir = path.join(JOBS_DIR, productId);
  console.log(`\n📌 PHIÊN LÀM VIỆC: ${productId} | Chế độ Visual: ${opts.autoFlow ? 'VEO 3.1 AUTO' : 'KEN BURNS FAST'}`);

  const needWave2 = opts.force || !(await fileExists(path.join(jobDir, '02_audit.json'))) || !(await fileExists(path.join(jobDir, '03_compliance.json')));
  if (needWave2) {
    console.log('\n⚡ [WAVE 2] Chạy song song Product Audit & Policy Gate...');
    await Promise.all([
      runNodeScript('scripts/02_audit_product.mjs', [productId]),
      runNodeScript('scripts/03_policy_gate.mjs', [productId, opts.commission])
    ]);
  }

  const needWave3 = opts.force || !(await fileExists(path.join(jobDir, '04_script_audio.json')));
  if (needWave3) {
    await runNodeScript('scripts/04_generate_script_tts.mjs', [productId, opts.voice]);
  }

  const needWave4 = opts.force || !(await fileExists(path.join(jobDir, '05_prompts_clips.json'))) || !(await fileExists(path.join(jobDir, 'final_output', '07_metadata.json')));
  if (needWave4) {
    console.log('\n⚡ [WAVE 4] Chạy song song Anti-Morphing Prompts & Multi-Platform SEO...');
    await Promise.all([
      runNodeScript('scripts/05_generate_visuals.mjs', [productId]),
      runNodeScript('scripts/07_package_metadata.mjs', [productId])
    ]);
  }

  if (opts.autoFlow) {
    await runNodeScript('scripts/05b_auto_google_flow.mjs', [productId]);
  }

  const finalVideoPath = path.join(jobDir, 'final_output', `${productId}_tiktok.mp4`);
  if (opts.force || !(await fileExists(finalVideoPath))) {
    await runNodeScript('remotion/render.mjs', [productId]);
  }

  if (opts.publishMode !== 'none') {
    await runNodeScript('scripts/08_auto_publish.mjs', [productId, '--mode', opts.publishMode]);
  }

  if (process.env.GOOGLE_SHEET_ID) {
    await runNodeScript('scripts/11_google_sheets_sync.mjs', ['--push-stats']).catch(() => {});
  }

  const elapsed = ((Date.now() - startAll) / 1000).toFixed(1);
  console.log(`\n🎉 HOÀN TẤT TOÀN BỘ PIPELINE CHO [${productId}] TRONG ${elapsed} GIÂY!`);
}

async function runGrowthOptimizeLoop(daysBack = '30', publishMode = 'schedule') {
  await preflightCheck();
  await runNodeScript('scripts/09_sync_affiliate_stats.mjs', [daysBack]);
  const scaleArgs = publishMode !== 'none' ? ['--publish-mode', publishMode] : [];
  await runNodeScript('scripts/10_scale_winning_videos.mjs', scaleArgs);
  if (process.env.GOOGLE_SHEET_ID) {
    await runNodeScript('scripts/11_google_sheets_sync.mjs', ['--push-stats']);
  }
  console.log('\n✅ HOÀN TẤT CHU TRÌNH TỐI ƯU DOANH THU!');
}

function parseArgs(argv) {
  const command = argv[0] || 'help';
  const rest = argv.slice(1);
  const opts = {
    target: null,
    customAffUrl: '',
    commission: '0.08',
    voice: 'Aoede',
    autoFlow: false,
    publishMode: 'draft',
    skipAffGen: false,
    resumeId: null,
    force: false,
    days: '30',
    interval: '120'
  };

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--auto-flow') opts.autoFlow = true;
    else if (a === '--skip-aff') opts.skipAffGen = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--aff-url' && rest[i + 1]) opts.customAffUrl = rest[++i];
    else if (a === '--commission' && rest[i + 1]) opts.commission = rest[++i];
    else if (a === '--voice' && rest[i + 1]) opts.voice = rest[++i];
    else if (a === '--publish-mode' && rest[i + 1]) opts.publishMode = rest[++i];
    else if (a === '--resume' && rest[i + 1]) opts.resumeId = rest[++i];
    else if (a === '--days' && rest[i + 1]) opts.days = rest[++i];
    else if (a === '--interval' && rest[i + 1]) opts.interval = rest[++i];
    else if (!a.startsWith('--') && !opts.target) opts.target = a;
  }
  return { command, opts };
}

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));

  switch (command) {
    case 'setup':
      await runSetupAndLogin();
      break;
    case 'run':
      await preflightCheck();
      if (!opts.target && !opts.resumeId) throw new Error('Thiếu URL sản phẩm hoặc --resume <product_id>.');
      await executeFullProductPipeline(opts.target, opts);
      break;
    case 'batch': {
      await preflightCheck();
      if (!opts.target) throw new Error('Thiếu đường dẫn file danh sách URL.');
      const fileContent = await fs.readFile(path.resolve(opts.target), 'utf-8');
      const urls = fileContent.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('http'));
      for (let i = 0; i < urls.length; i++) {
        try {
          await executeFullProductPipeline(urls[i], { ...opts, resumeId: null });
        } catch (err) {
          console.error(`⚠️ Bỏ qua link lỗi (${urls[i]}): ${err.message}`);
        }
      }
      break;
    }
    case 'sheet-sync': {
      await preflightCheck();
      await runNodeScript('scripts/11_google_sheets_sync.mjs', opts.autoFlow ? ['--auto-flow'] : []);
      break;
    }
    case 'daemon': {
      await preflightCheck();
      const args = ['--daemon', '--interval', opts.interval];
      if (opts.autoFlow) args.push('--auto-flow');
      await runNodeScript('scripts/11_google_sheets_sync.mjs', args);
      break;
    }
    case 'optimize':
      await runGrowthOptimizeLoop(opts.days, opts.publishMode);
      break;
    default:
      console.log('Dùng: node affiliate-cli.mjs [setup|run|batch|sheet-sync|daemon|optimize]');
      break;
  }
}

main().catch((err) => {
  console.error(`\n❌ [LỖI HỆ THỐNG]: ${err.message}`);
  process.exit(1);
});
