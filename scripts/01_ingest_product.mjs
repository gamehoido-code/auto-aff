import { chromium } from 'playwright';
import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';

const PROFILE_DIR = path.resolve('./config/profiles/ecom');
const JOBS_DIR = path.resolve('./jobs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randomDelay = (min, max) => sleep(Math.floor(Math.random() * (max - min + 1) + min));

async function downloadAndConvertImage(url, destPath) {
  try {
    const cleanUrl = url.startsWith('//') ? `https:${url}` : url;
    const res = await fetch(cleanUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    if (!res.ok) return null;
    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    await sharp(buffer).jpeg({ quality: 92 }).toFile(destPath);
    return destPath;
  } catch (err) {
    console.warn(`[WARN] Bỏ qua ảnh lỗi (${url}):`, err.message);
    return null;
  }
}

async function humanScrollToReviews(page) {
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, 750);
    await randomDelay(600, 1100);
  }
}

async function runLoginMode() {
  await fs.mkdir(PROFILE_DIR, { recursive: true });
  console.log('>>> Đang mở Chrome Profile. Hãy đăng nhập Shopee và Lazada, sau đó đóng trình duyệt.');
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1366, height: 860 },
    args: ['--disable-blink-features=AutomationControlled']
  });
  const page = await context.newPage();
  await page.goto('https://shopee.vn/buyer/login');
  await page.waitForEvent('close', { timeout: 0 }).catch(() => {});
  await context.close();
  console.log('>>> Đã lưu session đăng nhập thành công!');
}

async function ingestProduct(inputUrl, affiliateUrl = '') {
  await fs.mkdir(PROFILE_DIR, { recursive: true });

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1366, height: 860 },
    args: ['--disable-blink-features=AutomationControlled']
  });

  const page = await context.newPage();

  const captured = {
    shopeePdp: null,
    shopeeRatings: [],
    lazadaReviews: []
  };

  page.on('response', async (response) => {
    const url = response.url();
    if (response.status() !== 200) return;

    try {
      if (url.includes('/api/v4/pdp/get_pc') || url.includes('/api/v4/item/get')) {
        const json = await response.json();
        if (json?.data?.item || json?.data) {
          captured.shopeePdp = json.data;
          console.log('[OK] Đã bắt được JSON chi tiết sản phẩm Shopee');
        }
      }

      if (url.includes('/api/v2/item/get_ratings')) {
        const json = await response.json();
        const ratings = json?.data?.ratings || [];
        if (ratings.length > 0) {
          captured.shopeeRatings.push(...ratings);
          console.log(`[OK] Đã bắt thêm ${ratings.length} đánh giá Shopee`);
        }
      }

      if (url.includes('mtop.lazada.review') || url.includes('getReviewList')) {
        const text = await response.text();
        const jsonStr = text.replace(/^[^(]+\(/, '').replace(/\);?$/, '');
        const json = JSON.parse(jsonStr);
        const items = json?.data?.model?.items || [];
        if (items.length > 0) {
          captured.lazadaReviews.push(...items);
          console.log(`[OK] Đã bắt thêm ${items.length} đánh giá Lazada`);
        }
      }
    } catch {
      // Ignore non-JSON
    }
  });

  console.log(`>>> Đang truy cập: ${inputUrl}`);
  await page.goto(inputUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await randomDelay(2500, 4000);

  const currentUrl = page.url();
  if (currentUrl.includes('/buyer/login') || currentUrl.includes('verify')) {
    console.error('[LỖI] Phiên đăng nhập hết hạn hoặc dính Captcha. Hãy xử lý thủ công trên cửa sổ Chrome đang mở (chờ 30s)...');
    await sleep(30000);
  }

  await humanScrollToReviews(page);

  try {
    const lowStarTab = page.locator('text=/3 Sao|2 Sao|1 Sao|3 Stars|2 Stars/i').first();
    if (await lowStarTab.isVisible({ timeout: 2000 })) {
      await lowStarTab.click();
      await randomDelay(1500, 2500);
    }
  } catch {
    // Optional
  }

  let normalizedData = null;

  if (currentUrl.includes('shopee.vn')) {
    if (!captured.shopeePdp) {
      throw new Error('Không bắt được gói tin PDP của Shopee. Hãy kiểm tra lại login session.');
    }
    const item = captured.shopeePdp.item || captured.shopeePdp;
    const productId = `shp_${item.itemid}`;

    const rawImages = (item.images || []).map(
      (imgId) => `https://down-vn.img.susercontent.com/file/${imgId}`
    );

    const reviews = captured.shopeeRatings.map((r) => ({
      rating: r.rating_star,
      author: r.author_username || 'Ẩn danh',
      comment: (r.comment || '').trim(),
      variant: r.product_items?.[0]?.model_name || '',
      images: (r.images || []).map((id) => `https://down-vn.img.susercontent.com/file/${id}`)
    }));

    normalizedData = {
      platform: 'shopee',
      product_id: productId,
      source_url: currentUrl,
      affiliate_url: affiliateUrl || currentUrl,
      raw_title: item.title || '',
      price_min: (item.price_min || item.price || 0) / 100000,
      price_max: (item.price_max || item.price || 0) / 100000,
      sold_count: item.historical_sold || 0,
      rating_avg: item.item_rating?.rating_star || 0,
      description: item.description || '',
      attributes: (item.attributes || []).map((a) => `${a.name}: ${a.value}`),
      raw_image_urls: rawImages,
      low_star_reviews: reviews.filter((r) => r.rating <= 3 && r.comment.length > 5),
      proof_reviews: reviews.filter((r) => r.rating >= 4 && r.images.length > 0)
    };
  } else if (currentUrl.includes('lazada.vn')) {
    const moduleData = await page.evaluate(() => window.__moduleData__ || null);
    if (!moduleData?.data?.root?.fields) {
      throw new Error('Không trích xuất được window.__moduleData__ từ Lazada.');
    }

    const fields = moduleData.data.root.fields;
    const itemId = fields.primaryKey?.itemId || Date.now();
    const productId = `lzd_${itemId}`;

    const rawImages = (fields.skuGalleries?.['0'] || [])
      .filter((g) => g.type === 'img' && g.src)
      .map((g) => g.src.replace(/_\d+x\d+q\d+\.jpg.*$/, ''));

    const reviews = captured.lazadaReviews.map((r) => ({
      rating: r.rating || 5,
      author: r.buyerName || 'Khách Lazada',
      comment: (r.reviewContent || '').trim(),
      variant: r.skuInfo || '',
      images: (r.images || []).map((img) => img.url)
    }));

    normalizedData = {
      platform: 'lazada',
      product_id: productId,
      source_url: currentUrl,
      affiliate_url: affiliateUrl || currentUrl,
      raw_title: fields.product?.title || '',
      price_min: fields.price?.salePrice?.value || 0,
      price_max: fields.price?.originalPrice?.value || 0,
      sold_count: fields.review?.ratings?.totalCount || 0,
      rating_avg: fields.review?.ratings?.average || 0,
      description: fields.product?.desc || '',
      attributes: Object.entries(fields.specifications || {}).map(([k, v]) => `${k}: ${v}`),
      raw_image_urls: rawImages,
      low_star_reviews: reviews.filter((r) => r.rating <= 3 && r.comment.length > 5),
      proof_reviews: reviews.filter((r) => r.rating >= 4 && r.images.length > 0)
    };
  } else {
    throw new Error(`Chưa hỗ trợ domain này: ${currentUrl}`);
  }

  const jobFolder = path.join(JOBS_DIR, normalizedData.product_id);
  const rawImgFolder = path.join(jobFolder, 'assets', 'raw_images');
  const reviewImgFolder = path.join(jobFolder, 'assets', 'review_images');
  await fs.mkdir(rawImgFolder, { recursive: true });
  await fs.mkdir(reviewImgFolder, { recursive: true });

  console.log(`>>> Đang tải và chuẩn hóa ${normalizedData.raw_image_urls.length} ảnh sản phẩm...`);
  const localRawImages = [];
  for (let i = 0; i < Math.min(normalizedData.raw_image_urls.length, 10); i++) {
    const dest = path.join(rawImgFolder, `prod_${String(i + 1).padStart(2, '0')}.jpg`);
    const saved = await downloadAndConvertImage(normalizedData.raw_image_urls[i], dest);
    if (saved) localRawImages.push(saved);
  }

  const localReviewImages = [];
  let revIdx = 1;
  for (const rev of normalizedData.proof_reviews) {
    for (const imgUrl of rev.images) {
      if (revIdx > 5) break;
      const dest = path.join(reviewImgFolder, `rev_${String(revIdx).padStart(2, '0')}.jpg`);
      const saved = await downloadAndConvertImage(imgUrl, dest);
      if (saved) {
        localReviewImages.push({ file: saved, comment: rev.comment, rating: rev.rating });
        revIdx++;
      }
    }
  }

  normalizedData.local_assets = {
    product_images: localRawImages,
    review_images: localReviewImages
  };

  const outputPath = path.join(jobFolder, '01_raw.json');
  await fs.writeFile(outputPath, JSON.stringify(normalizedData, null, 2), 'utf-8');

  console.log(`\n✅ HOÀN TẤT STAGE 1! Dữ liệu đã lưu tại: ${outputPath}`);
  await context.close();
}

const args = process.argv.slice(2);
if (args.includes('--login')) {
  runLoginMode();
} else {
  const productUrl = args[0];
  const affUrl = args[1] || '';
  if (!productUrl) {
    console.error('Cách dùng: node scripts/01_ingest_product.mjs "<LINK_SP>" "<LINK_AFFILIATE>"');
    process.exit(1);
  }
  ingestProduct(productUrl, affUrl).catch((err) => {
    console.error('[FATAL STAGE 1]:', err);
    process.exit(1);
  });
}
