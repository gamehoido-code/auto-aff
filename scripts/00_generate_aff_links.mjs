import { chromium } from 'playwright';
import fs from 'fs/promises';
import path from 'path';

const ECOM_PROFILE_DIR = path.resolve('./config/profiles/ecom');
const OUTPUT_MANIFEST = path.resolve('./jobs/00_aff_links.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randomDelay = (min, max) => sleep(Math.floor(Math.random() * (max - min + 1) + min));

async function runAffiliateLoginMode() {
  await fs.mkdir(ECOM_PROFILE_DIR, { recursive: true });
  console.log('>>> Đang mở Chrome Profile. Hãy đăng nhập 3 tab: Shopee Affiliate, Lazada AdSense, TikTok Creator Center, sau đó đóng trình duyệt.');

  const context = await chromium.launchPersistentContext(ECOM_PROFILE_DIR, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled']
  });

  const p1 = await context.newPage();
  await p1.goto('https://affiliate.shopee.vn/offer/custom_link');

  const p2 = await context.newPage();
  await p2.goto('https://adsense.lazada.vn/');

  const p3 = await context.newPage();
  await p3.goto('https://www.tiktok.com/creator-center/content');

  await p1.waitForEvent('close', { timeout: 0 }).catch(() => {});
  await context.close();
  console.log('>>> Đã lưu session Affiliate 3 sàn thành công!');
}

async function generateShopeeLinks(context, rawProductUrl, campaignTag = 'auto') {
  const page = await context.newPage();
  try {
    await page.goto('https://affiliate.shopee.vn/offer/custom_link', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await randomDelay(2000, 3500);

    if (page.url().includes('login')) {
      throw new Error('Hết phiên đăng nhập Shopee Affiliate. Chạy --login để đăng nhập lại.');
    }

    const results = {};
    for (const channel of ['reels', 'shorts']) {
      const urlInput = page.locator('textarea, input[placeholder*="shopee.vn" i], input[type="text"]').first();
      await urlInput.click();
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Backspace');
      await urlInput.fill(rawProductUrl);
      await randomDelay(500, 900);

      const subInputs = page.locator('input[placeholder*="Sub_id" i], input[placeholder*="Sub ID" i]');
      if ((await subInputs.count()) >= 1) await subInputs.nth(0).fill(channel);
      if ((await subInputs.count()) >= 2) await subInputs.nth(1).fill(campaignTag);

      const getLinkBtn = page.locator('button').filter({ hasText: /Lấy link|Get Link/i }).first();
      await getLinkBtn.click();
      await randomDelay(1500, 2500);

      const shortLinkInput = page.locator('input[value*="s.shopee.vn"], input[value*="shp.ee"], textarea').last();
      const shortUrl = await shortLinkInput.inputValue().catch(() => '');

      if (shortUrl && shortUrl.startsWith('http')) {
        results[channel] = shortUrl.trim();
      } else {
        const modalText = await page.locator('[role="dialog"]').innerText().catch(() => '');
        const match = modalText.match(/https:\/\/(s\.shopee\.vn|shp\.ee)\/[A-Za-z0-9]+/);
        results[channel] = match ? match[0] : rawProductUrl;
      }

      const closeBtn = page.locator('[role="dialog"] button[aria-label*="Close" i], [role="dialog"] .ant-modal-close').first();
      if (await closeBtn.isVisible({ timeout: 1000 })) {
        await closeBtn.click();
        await randomDelay(400, 700);
      }
    }

    return {
      platform: 'shopee',
      source_url: rawProductUrl,
      links_by_channel: results,
      default_affiliate_url: results.reels || rawProductUrl
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function generateLazadaLinks(context, rawProductUrl, campaignTag = 'auto') {
  const page = await context.newPage();
  try {
    await page.goto('https://adsense.lazada.vn/', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await randomDelay(2500, 4000);

    if (page.url().includes('login')) {
      throw new Error('Hết phiên đăng nhập Lazada AdSense. Chạy --login để đăng nhập lại.');
    }

    const linkToolMenu = page.locator('text=/Link Generator|Tạo link|Custom Link/i').first();
    if (await linkToolMenu.isVisible({ timeout: 4000 })) {
      await linkToolMenu.click();
      await randomDelay(1500, 2500);
    }

    const results = {};
    for (const channel of ['reels', 'shorts']) {
      const urlInput = page.locator('input[placeholder*="lazada.vn" i], textarea').first();
      await urlInput.click();
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Backspace');
      await urlInput.fill(rawProductUrl);

      const subInput = page.locator('input[placeholder*="sub" i]').first();
      if (await subInput.isVisible({ timeout: 1500 })) {
        await subInput.fill(`${channel}_${campaignTag}`);
      }

      const genBtn = page.locator('button').filter({ hasText: /Generate|Tạo link|Get Link/i }).first();
      await genBtn.click();
      await randomDelay(1500, 2500);

      const outInput = page.locator('input[value*="s.lazada.vn"], input[value*="c.lazada.vn"]').first();
      const shortUrl = await outInput.inputValue().catch(() => '');
      results[channel] = shortUrl && shortUrl.startsWith('http') ? shortUrl.trim() : rawProductUrl;
    }

    return {
      platform: 'lazada',
      source_url: rawProductUrl,
      links_by_channel: results,
      default_affiliate_url: results.reels || rawProductUrl
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function addTikTokProductToShowcase(context, rawTikTokUrl) {
  const page = await context.newPage();
  try {
    await page.goto(rawTikTokUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await randomDelay(2500, 4000);

    const finalUrl = page.url();
    const idMatch = finalUrl.match(/\/product\/(\d+)/) || finalUrl.match(/(\d{15,22})/);
    const tiktokProductId = idMatch ? idMatch[1] : '';

    const addShowcaseBtn = page
      .locator('button')
      .filter({ hasText: /Add to Showcase|Thêm vào trưng bày|Thêm sản phẩm/i })
      .first();

    let showcaseAdded = false;
    if (await addShowcaseBtn.isVisible({ timeout: 4000 })) {
      await addShowcaseBtn.click();
      await randomDelay(1500, 2500);
      showcaseAdded = true;
    }

    return {
      platform: 'tiktok_shop',
      source_url: finalUrl,
      tiktok_product_id: tiktokProductId,
      showcase_added: showcaseAdded,
      links_by_channel: {
        tiktok: `ANCHOR_ID:${tiktokProductId}`,
        reels: finalUrl,
        shorts: finalUrl
      },
      default_affiliate_url: finalUrl
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function runStage0(urlList, campaignTag = 'batch1') {
  await fs.mkdir(ECOM_PROFILE_DIR, { recursive: true });
  await fs.mkdir(path.dirname(OUTPUT_MANIFEST), { recursive: true });

  const context = await chromium.launchPersistentContext(ECOM_PROFILE_DIR, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled']
  });

  const manifestItems = [];

  try {
    for (const rawUrl of urlList) {
      console.log(`\n>>> [Stage 0] Đang xử lý tạo link Affiliate cho: ${rawUrl}`);
      let itemResult = null;

      if (rawUrl.includes('shopee.vn') || rawUrl.includes('shp.ee')) {
        itemResult = await generateShopeeLinks(context, rawUrl, campaignTag);
      } else if (rawUrl.includes('lazada.vn')) {
        itemResult = await generateLazadaLinks(context, rawUrl, campaignTag);
      } else if (rawUrl.includes('tiktok.com')) {
        itemResult = await addTikTokProductToShowcase(context, rawUrl);
      } else {
        console.warn(`[WARN] Không nhận diện được sàn của link: ${rawUrl}`);
        continue;
      }

      manifestItems.push(itemResult);
      console.log(`   ✅ Hoàn tất: Reels=${itemResult.links_by_channel.reels} | Shorts=${itemResult.links_by_channel.shorts}`);
      await randomDelay(1500, 2500);
    }
  } finally {
    await context.close();
  }

  await fs.writeFile(OUTPUT_MANIFEST, JSON.stringify({ generated_at: new Date().toISOString(), items: manifestItems }, null, 2), 'utf-8');
  console.log(`\n🎉 HOÀN TẤT STAGE 0! Danh sách link tracking đã lưu tại: ${OUTPUT_MANIFEST}`);
}

const args = process.argv.slice(2);
if (args.includes('--login')) {
  runAffiliateLoginMode();
} else {
  const urls = args.filter((a) => a.startsWith('http'));
  if (urls.length === 0) {
    console.error('Cách dùng:\n  1. Đăng nhập cổng Affiliate: node scripts/00_generate_aff_links.mjs --login\n  2. Tạo link hàng loạt:      node scripts/00_generate_aff_links.mjs "<URL_1>" "<URL_2>"');
    process.exit(1);
  }
  runStage0(urls).catch((err) => {
    console.error('[FATAL STAGE 0]:', err.message);
    process.exit(1);
  });
}
