import { chromium } from 'playwright';
import fs from 'fs/promises';
import path from 'path';

const TIKTOK_PROFILE = path.resolve('./config/profiles/tiktok');
const GOOGLE_PROFILE = path.resolve('./config/profiles/google');
const META_PROFILE = path.resolve('./config/profiles/ecom');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randomDelay = (min, max) => sleep(Math.floor(Math.random() * (max - min + 1) + min));

async function runStudioLoginMode() {
  await fs.mkdir(TIKTOK_PROFILE, { recursive: true });
  console.log('>>> Đang mở Chrome Profile TikTok. Hãy đăng nhập TikTok Studio, sau đó đóng trình duyệt.');

  const context = await chromium.launchPersistentContext(TIKTOK_PROFILE, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 920 },
    args: ['--disable-blink-features=AutomationControlled']
  });

  const page = await context.newPage();
  await page.goto('https://www.tiktok.com/login');
  await page.waitForEvent('close', { timeout: 0 }).catch(() => {});
  await context.close();
  console.log('>>> Đã lưu session TikTok Studio thành công!');
}

async function publishTikTok(videoPath, tiktokMeta, cleanProductName, publishMode = 'schedule') {
  console.log(`\n>>> [Stage 8 - TikTok] Đang xử lý chế độ: ${publishMode.toUpperCase()}...`);
  await fs.mkdir(TIKTOK_PROFILE, { recursive: true });

  const context = await chromium.launchPersistentContext(TIKTOK_PROFILE, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 920 },
    args: ['--disable-blink-features=AutomationControlled']
  });

  const page = await context.newPage();
  try {
    await page.goto('https://www.tiktok.com/tiktokstudio/upload?from=webapp', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await randomDelay(2500, 4000);

    if (page.url().includes('/login')) {
      throw new Error('Hết phiên đăng nhập TikTok Studio.');
    }

    const fileInput = page.locator('input[type="file"][accept*="video"], input[type="file"]').first();
    await fileInput.waitFor({ state: 'attached', timeout: 15000 });
    await fileInput.setInputFiles(videoPath);

    const captionEditor = page.locator('div[contenteditable="true"][role="textbox"], div[contenteditable="true"]').first();
    await captionEditor.waitFor({ state: 'visible', timeout: 45000 });
    await randomDelay(1500, 2000);

    await captionEditor.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(tiktokMeta.caption);
    await randomDelay(1000, 1500);

    try {
      const addLinkBtn = page.locator('button, div[role="button"]').filter({ hasText: /Add link|Thêm liên kết/i }).first();
      if (await addLinkBtn.isVisible({ timeout: 4000 })) {
        await addLinkBtn.click();
        await randomDelay(1000, 1500);

        const productOption = page.locator('text=/Product|Sản phẩm/i').first();
        if (await productOption.isVisible({ timeout: 2500 })) {
          await productOption.click();
          await randomDelay(1500, 2500);

          const searchInput = page.locator('[role="dialog"] input[type="text"]').first();
          if (await searchInput.isVisible({ timeout: 2500 })) {
            await searchInput.fill(cleanProductName.slice(0, 25));
            await page.keyboard.press('Enter');
            await randomDelay(1500, 2500);
          }

          const firstCheckbox = page.locator('[role="dialog"] input[type="checkbox"], [role="dialog"] [role="radio"]').first();
          if (await firstCheckbox.isVisible({ timeout: 2500 })) {
            await firstCheckbox.click();
            await randomDelay(500, 800);

            const confirmAddBtn = page.locator('[role="dialog"] button').filter({ hasText: /Next|Add|Thêm|Tiếp/i }).last();
            await confirmAddBtn.click();
            await randomDelay(800, 1200);

            const anchorInput = page.locator('[role="dialog"] input[type="text"]').last();
            if (await anchorInput.isVisible({ timeout: 1500 })) {
              await anchorInput.fill(tiktokMeta.cart_anchor_text.slice(0, 28));
            }
            const doneBtn = page.locator('[role="dialog"] button').filter({ hasText: /Add|Save|Xong|Thêm/i }).last();
            await doneBtn.click();
            console.log('   ✔ Đã gắn thành công thẻ Giỏ hàng TikTok Shop!');
          }
        }
      }
    } catch {
      console.warn('   ⚠️ Bỏ qua gắn giỏ hàng tự động trên web.');
    }

    if (publishMode === 'draft') {
      const draftBtn = page.locator('button').filter({ hasText: /Save draft|Lưu bản nháp/i }).first();
      await draftBtn.click();
    } else {
      if (publishMode === 'schedule') {
        const scheduleRadio = page.locator('label, span, div').filter({ hasText: /^Schedule$|^Lên lịch$/i }).first();
        if (await scheduleRadio.isVisible({ timeout: 3000 })) {
          await scheduleRadio.click();
          await randomDelay(1000, 1500);
        }
      }

      const postBtn = page.locator('button').filter({ hasText: /^Post$|^Đăng$|^Schedule$|^Lên lịch$/i }).last();
      for (let i = 0; i < 30; i++) {
        if (!(await postBtn.isDisabled().catch(() => true))) break;
        await sleep(3000);
      }
      await postBtn.click();
      await randomDelay(2000, 3000);

      const confirmPost = page.locator('[role="dialog"] button').filter({ hasText: /Post now|Đăng ngay|Confirm/i }).last();
      if (await confirmPost.isVisible({ timeout: 2500 })) {
        await confirmPost.click();
      }
    }

    await page.waitForURL(/content|manage|post/i, { timeout: 20000 }).catch(() => sleep(5000));
    console.log(`   ✅ Hoàn tất xuất bản TikTok (${publishMode})!`);
  } finally {
    await context.close();
  }
}

async function publishFacebookReels(videoPath, reelsMeta, publishMode = 'publish') {
  console.log(`\n>>> [Stage 8 - Facebook Reels] Đang mở Meta Business Suite...`);
  await fs.mkdir(META_PROFILE, { recursive: true });

  const context = await chromium.launchPersistentContext(META_PROFILE, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 920 },
    args: ['--disable-blink-features=AutomationControlled']
  });

  const page = await context.newPage();
  try {
    await page.goto('https://business.facebook.com/latest/reels_composer', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await randomDelay(3000, 4500);

    if (page.url().includes('login')) {
      throw new Error('Hết phiên đăng nhập Meta Business Suite.');
    }

    const fileInput = page.locator('input[type="file"][accept*="video"], input[type="file"]').first();
    await fileInput.waitFor({ state: 'attached', timeout: 20000 });
    await fileInput.setInputFiles(videoPath);

    const descBox = page.locator('div[role="textbox"][contenteditable="true"]').first();
    await descBox.waitFor({ state: 'visible', timeout: 30000 });
    await descBox.click();
    await page.keyboard.insertText(reelsMeta.caption);
    await randomDelay(1500, 2500);

    for (let step = 0; step < 2; step++) {
      const nextBtn = page.locator('div[role="button"], button').filter({ hasText: /^Next$|^Tiếp$/i }).last();
      if (await nextBtn.isVisible({ timeout: 5000 })) {
        await nextBtn.click();
        await randomDelay(1500, 2500);
      }
    }

    if (publishMode === 'schedule') {
      const scheduleTab = page.locator('div[role="button"], span').filter({ hasText: /^Schedule$|^Lên lịch$/i }).first();
      if (await scheduleTab.isVisible({ timeout: 3000 })) {
        await scheduleTab.click();
        await randomDelay(1000, 1500);
      }
    }

    const shareBtn = page.locator('div[role="button"], button').filter({ hasText: /^Share$|^Chia sẻ$|^Publish$|^Đăng$|^Schedule$|^Lên lịch$/i }).last();
    for (let i = 0; i < 30; i++) {
      const ariaDisabled = await shareBtn.getAttribute('aria-disabled');
      if (ariaDisabled !== 'true') break;
      await sleep(3000);
    }

    await shareBtn.click();
    await sleep(6000);

    if (publishMode === 'publish' && reelsMeta.pinned_comment) {
      await page.goto('https://business.facebook.com/latest/posts/published_posts', { waitUntil: 'domcontentloaded' });
      await randomDelay(3000, 4500);

      const latestPostRow = page.locator('table tbody tr, [role="row"]').nth(1);
      if (await latestPostRow.isVisible({ timeout: 5000 })) {
        await latestPostRow.click();
        await randomDelay(2000, 3000);

        const commentBox = page.locator('div[role="textbox"][aria-label*="comment" i], div[role="textbox"][aria-label*="bình luận" i]').first();
        if (await commentBox.isVisible({ timeout: 4000 })) {
          await commentBox.click();
          await page.keyboard.insertText(reelsMeta.pinned_comment);
          await page.keyboard.press('Enter');
          await randomDelay(2000, 3000);
          console.log('   ✔ Đã tự động bình luận link Affiliate dưới Reels!');
        }
      }
    }

    console.log(`   ✅ Hoàn tất xuất bản Facebook Reels (${publishMode})!`);
  } finally {
    await context.close();
  }
}

async function publishYouTubeShorts(videoPath, shortsMeta, publishMode = 'schedule') {
  console.log(`\n>>> [Stage 8 - YouTube Shorts] Đang xử lý chế độ: ${publishMode.toUpperCase()}...`);
  await fs.mkdir(GOOGLE_PROFILE, { recursive: true });

  const context = await chromium.launchPersistentContext(GOOGLE_PROFILE, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 920 },
    args: ['--disable-blink-features=AutomationControlled']
  });

  const page = await context.newPage();
  try {
    await page.goto('https://studio.youtube.com', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await randomDelay(2500, 4000);

    const createBtn = page.locator('#create-icon, button[aria-label*="Create" i], button[aria-label*="Tạo" i]').first();
    await createBtn.click();
    await randomDelay(600, 1000);

    const uploadMenu = page.locator('tp-yt-paper-item, [role="menuitem"]').filter({ hasText: /Upload videos|Tải video lên/i }).first();
    await uploadMenu.click();
    await randomDelay(800, 1500);

    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles(videoPath);

    const textboxes = page.locator('#textbox[contenteditable="true"]');
    const titleBox = textboxes.nth(0);
    await titleBox.waitFor({ state: 'visible', timeout: 30000 });

    await titleBox.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    const finalTitle = shortsMeta.title.toLowerCase().includes('#shorts') ? shortsMeta.title : `${shortsMeta.title} #Shorts`.slice(0, 98);
    await page.keyboard.insertText(finalTitle);

    const descBox = textboxes.nth(1);
    await descBox.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(shortsMeta.description);

    const notForKids = page.locator('tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]').first();
    if (await notForKids.isVisible({ timeout: 3000 })) {
      await notForKids.click();
    }

    for (let i = 0; i < 40; i++) {
      const statusText = await page.locator('.progress-label').first().innerText().catch(() => '');
      if (/Checks|Processing|complete|xong|xử lý|SD|HD/i.test(statusText) && !/Uploading|Đang tải lên/i.test(statusText)) {
        break;
      }
      await sleep(3000);
    }

    if (publishMode === 'draft') {
      const closeBtn = page.locator('ytcp-button#close-button').first();
      await closeBtn.click();
    } else {
      for (let i = 0; i < 3; i++) {
        const nextBtn = page.locator('ytcp-button#next-button').first();
        await nextBtn.click();
        await randomDelay(800, 1200);
      }

      if (publishMode === 'schedule') {
        const scheduleRadio = page.locator('#schedule-radio-button, tp-yt-paper-radio-button[name="SCHEDULE"]').first();
        await scheduleRadio.click();
        await randomDelay(800, 1200);
      } else {
        const publicRadio = page.locator('tp-yt-paper-radio-button[name="PUBLIC"]').first();
        await publicRadio.click();
        await randomDelay(800, 1200);
      }

      const doneBtn = page.locator('ytcp-button#done-button').first();
      await doneBtn.click();
      await randomDelay(3000, 4500);
    }

    console.log(`   ✅ Hoàn tất xuất bản YouTube Shorts (${publishMode})!`);
  } finally {
    await context.close();
  }
}

async function runStage8Publish(jobInput, mode = 'schedule') {
  const jobFolder = jobInput.endsWith('.json')
    ? path.dirname(path.resolve(jobInput))
    : path.resolve('./jobs', jobInput);

  const metaData = JSON.parse(await fs.readFile(path.join(jobFolder, 'final_output', '07_metadata.json'), 'utf-8'));
  const videos = metaData.video_files || {};

  const tiktokVid = videos.tiktok;
  const reelsVid = videos.facebook_reels;
  const shortsVid = videos.youtube_shorts;

  await fs.access(tiktokVid);
  await fs.access(reelsVid);
  await fs.access(shortsVid);

  console.log(`\n🚀 [WAVE 6] Khởi chạy xuất bản đồng thời 3 nền tảng (3 video CTA riêng biệt) cho: ${metaData.clean_name}`);
  const results = await Promise.allSettled([
    publishTikTok(tiktokVid, metaData.platforms.tiktok, metaData.clean_name, mode),
    publishFacebookReels(reelsVid, metaData.platforms.facebook_reels, mode === 'draft' ? 'draft' : 'publish'),
    publishYouTubeShorts(shortsVid, metaData.platforms.youtube_shorts, mode)
  ]);

  results.forEach((res, idx) => {
    const names = ['TikTok Shop', 'Facebook Reels', 'YouTube Shorts'];
    if (res.status === 'fulfilled') console.log(`   ✔ ${names[idx]}: THÀNH CÔNG`);
    else console.error(`   ✖ ${names[idx]}: LỖI (${res.reason?.message})`);
  });
}

const args = process.argv.slice(2);
if (args.includes('--login')) {
  runStudioLoginMode();
} else {
  const target = args.find((a) => !a.startsWith('--'));
  const modeIdx = args.indexOf('--mode');
  const publishMode = modeIdx !== -1 && args[modeIdx + 1] ? args[modeIdx + 1] : 'schedule';

  if (!target) {
    console.error('Cách dùng: node scripts/08_auto_publish.mjs <product_id> --mode [draft|schedule|publish]');
    process.exit(1);
  }

  runStage8Publish(target, publishMode).catch((err) => {
    console.error('[FATAL STAGE 8]:', err.message);
    process.exit(1);
  });
}
