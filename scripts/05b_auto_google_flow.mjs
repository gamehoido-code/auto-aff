import { chromium } from 'playwright';
import fs from 'fs/promises';
import path from 'path';

const PROFILE_DIR = path.resolve('./config/profiles/google');
const FLOW_URL = 'https://labs.google/fx/tools/flow';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randomDelay = (min, max) => sleep(Math.floor(Math.random() * (max - min + 1) + min));

async function isValidClipExists(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.size > 100 * 1024;
  } catch {
    return false;
  }
}

async function runGoogleLoginMode() {
  await fs.mkdir(PROFILE_DIR, { recursive: true });
  console.log('>>> Đang mở Chrome Profile. Hãy đăng nhập tài khoản Google có quyền truy cập Google Flow, sau đó đóng trình duyệt.');

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 920 },
    args: ['--disable-blink-features=AutomationControlled']
  });

  const page = await context.newPage();
  await page.goto(FLOW_URL);
  await page.waitForEvent('close', { timeout: 0 }).catch(() => {});
  await context.close();
  console.log('>>> Đã lưu phiên đăng nhập Google Flow thành công!');
}

async function selectGenerationMode(page, hasReferenceImage) {
  try {
    const modeDropdown = page
      .locator('button')
      .filter({ hasText: /Text to Video|Frames to Video|Ingredients to Video/i })
      .first();

    if (await modeDropdown.isVisible({ timeout: 3000 })) {
      const currentText = await modeDropdown.innerText();
      const targetRegex = hasReferenceImage ? /Frames to Video/i : /Text to Video/i;

      if (!targetRegex.test(currentText)) {
        await modeDropdown.click();
        await randomDelay(500, 900);
        const option = page.locator('[role="menuitem"], [role="option"], button, div').filter({ hasText: targetRegex }).last();
        await option.click();
        await randomDelay(600, 1000);
      }
    }
  } catch {
    // Keep default mode
  }
}

async function ensureVerticalAspectRatio(page) {
  try {
    const settingsBtn = page
      .locator('button[aria-label*="Settings" i], button[aria-label*="Tune" i], button:has-text("9:16"), button:has-text("16:9")')
      .first();

    if (await settingsBtn.isVisible({ timeout: 2500 })) {
      await settingsBtn.click();
      await randomDelay(400, 800);

      const portraitOption = page.locator('text=/9:16|Portrait/i').first();
      if (await portraitOption.isVisible({ timeout: 1500 })) {
        await portraitOption.click();
        await randomDelay(300, 600);
      }

      await page.keyboard.press('Escape');
      await randomDelay(300, 500);
    }
  } catch {
    // Ignore
  }
}

async function uploadReferenceFrame(page, imagePath) {
  console.log(`   ↳ Đang nạp ảnh tham chiếu khóa chủ thể: ${path.basename(imagePath)}`);

  const fileInputs = page.locator('input[type="file"]');
  const inputCount = await fileInputs.count();

  if (inputCount > 0) {
    await fileInputs.first().setInputFiles(imagePath);
  } else {
    const addFrameBtn = page
      .locator('button[aria-label*="Add" i], button[aria-label*="Upload" i], button:has-text("+")')
      .first();
    const [fileChooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 10000 }),
      addFrameBtn.click()
    ]);
    await fileChooser.setFiles(imagePath);
  }

  await randomDelay(1800, 2800);

  const cropConfirmBtn = page
    .locator('button')
    .filter({ hasText: /Crop and save|Save|Confirm|Apply/i })
    .first();

  if (await cropConfirmBtn.isVisible({ timeout: 4000 })) {
    console.log('   ↳ Tự động xác nhận khung cắt (Crop) 9:16...');
    await cropConfirmBtn.click();
    await randomDelay(1200, 2000);
  }
}

async function waitAndDownloadGeneratedClip(page, destMp4Path, capturedVideoUrls, timeoutMs = 180000) {
  const startWait = Date.now();
  const initialUrlCount = capturedVideoUrls.size;

  console.log('   ↳ Đang chờ Veo 3.1 render video (tối đa 3 phút)...');

  while (Date.now() - startWait < timeoutMs) {
    if (capturedVideoUrls.size > initialUrlCount) {
      const urls = Array.from(capturedVideoUrls);
      const latestMp4Url = urls[urls.length - 1];
      try {
        const res = await page.request.get(latestMp4Url);
        if (res.ok()) {
          const buf = await res.body();
          if (buf.length > 100 * 1024) {
            await fs.writeFile(destMp4Path, buf);
            return true;
          }
        }
      } catch {
        // Fallback to UI button
      }
    }

    const downloadBtn = page
      .locator('button[aria-label*="Download" i], a[download], button:has-text("Download")')
      .first();

    if (await downloadBtn.isVisible({ timeout: 1000 })) {
      try {
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          downloadBtn.click()
        ]);
        await download.saveAs(destMp4Path);
        if (await isValidClipExists(destMp4Path)) return true;
      } catch {
        const hdOption = page.locator('text=/720p|1080p|Original/i').first();
        if (await hdOption.isVisible({ timeout: 1500 })) {
          const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            hdOption.click()
          ]);
          await download.saveAs(destMp4Path);
          if (await isValidClipExists(destMp4Path)) return true;
        }
      }
    }

    const errorToast = page.locator('text=/unable to generate|policy|limit reached|failed/i').first();
    if (await errorToast.isVisible({ timeout: 500 })) {
      const errText = await errorToast.innerText();
      throw new Error(`Google Flow từ chối tạo video: ${errText}`);
    }

    await sleep(4000);
  }

  throw new Error('Quá thời gian chờ 180s mà Google Flow chưa trả về clip.');
}

async function runAutoGoogleFlow(jobInput) {
  const jobFolder = jobInput.endsWith('.json')
    ? path.dirname(path.resolve(jobInput))
    : path.resolve('./jobs', jobInput);

  const visualPlanPath = path.join(jobFolder, '05_prompts_clips.json');
  const visualPlan = JSON.parse(await fs.readFile(visualPlanPath, 'utf-8'));

  await fs.mkdir(PROFILE_DIR, { recursive: true });
  await fs.mkdir(path.join(jobFolder, 'assets', 'clips'), { recursive: true });

  console.log(`>>> [Stage 5b] Khởi động tự động hóa Google Flow cho: ${visualPlan.clean_name}`);

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 920 },
    acceptDownloads: true,
    args: ['--disable-blink-features=AutomationControlled']
  });

  const page = await context.newPage();

  const capturedVideoUrls = new Set();
  page.on('response', (response) => {
    const url = response.url();
    const contentType = response.headers()['content-type'] || '';
    if (
      response.status() === 200 &&
      (contentType.includes('video/mp4') || url.includes('.mp4')) &&
      (url.includes('googleapis.com') || url.includes('googleusercontent.com'))
    ) {
      capturedVideoUrls.add(url);
    }
  });

  await page.goto(FLOW_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await randomDelay(3000, 4500);

  if (page.url().includes('accounts.google.com')) {
    console.error('[LỖI] Chưa đăng nhập tài khoản Google! Hãy chạy: node scripts/05b_auto_google_flow.mjs --login');
    await context.close();
    process.exit(1);
  }

  const newProjectBtn = page.locator('button:has-text("New project"), button:has-text("Create with Flow")').first();
  if (await newProjectBtn.isVisible({ timeout: 4000 })) {
    await newProjectBtn.click();
    await randomDelay(2000, 3000);
  }

  await ensureVerticalAspectRatio(page);

  let successCount = 0;
  for (const shot of visualPlan.shots) {
    const padId = String(shot.shot_id).padStart(2, '0');
    console.log(`\n🎬 Đang xử lý Shot ${padId}/${visualPlan.shots.length} [${shot.beat}]`);

    if (await isValidClipExists(shot.expected_clip_path)) {
      console.log(`   ✔ Đã có sẵn file ${path.basename(shot.expected_clip_path)}, bỏ qua.`);
      successCount++;
      continue;
    }

    let refExists = false;
    if (shot.reference_image_path) {
      try {
        await fs.access(shot.reference_image_path);
        refExists = true;
      } catch {
        refExists = false;
      }
    }

    try {
      await selectGenerationMode(page, refExists);

      const removePrevFrameBtn = page.locator('button[aria-label*="Remove" i], button[aria-label*="Clear" i]').first();
      if (await removePrevFrameBtn.isVisible({ timeout: 1000 })) {
        await removePrevFrameBtn.click();
        await randomDelay(400, 700);
      }

      if (refExists) {
        await uploadReferenceFrame(page, shot.reference_image_path);
      }

      const promptBox = page.locator('textarea, [contenteditable="true"]').first();
      await promptBox.click();
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Backspace');
      await randomDelay(300, 500);

      await promptBox.fill(shot.veo_video_prompt_9x16);
      await page.keyboard.type(' ');
      await randomDelay(600, 1000);

      const generateBtn = page
        .locator('button[aria-label*="Generate" i], button[aria-label*="Create" i], button:has-text("Generate")')
        .last();

      await generateBtn.click();
      console.log(`   ↳ Đã gửi lệnh tạo clip cho Shot ${padId}...`);

      const downloaded = await waitAndDownloadGeneratedClip(page, shot.expected_clip_path, capturedVideoUrls);
      if (downloaded) {
        console.log(`   ✅ Đã lưu thành công: ${shot.expected_clip_path}`);
        successCount++;
      }

      await randomDelay(3000, 5000);
    } catch (shotErr) {
      console.error(`   ⚠️ Lỗi tại Shot ${padId}: ${shotErr.message}`);
    }
  }

  console.log(`\n✅ HOÀN TẤT STAGE 5B! Đã tải thành công ${successCount}/${visualPlan.shots.length} clip Veo 3.1.`);
  await context.close();
}

const args = process.argv.slice(2);
if (args.includes('--login')) {
  runGoogleLoginMode();
} else {
  const target = args[0];
  if (!target) {
    console.error('Cách dùng: node scripts/05b_auto_google_flow.mjs <product_id>');
    process.exit(1);
  }
  runAutoGoogleFlow(target).catch((err) => {
    console.error('[FATAL STAGE 5B]:', err);
    process.exit(1);
  });
}
