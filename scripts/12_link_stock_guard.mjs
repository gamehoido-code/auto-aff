import { chromium } from 'playwright';
import fs from 'fs/promises';
import path from 'path';

const ECOM_PROFILE_DIR = path.resolve('./config/profiles/ecom');
const JOBS_DIR = path.resolve('./jobs');
const MASTER_CSV_PATH = path.join(JOBS_DIR, 'master_publish_schedule.csv');
const ALERTS_JSON_PATH = path.join(JOBS_DIR, 'stock_alerts.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randomDelay = (min, max) => sleep(Math.floor(Math.random() * (max - min + 1) + min));

function parseCsvRfc4180(rawContent) {
  const cleanText = rawContent.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < cleanText.length; i++) {
    const c = cleanText[i], n = cleanText[i + 1];
    if (inQuotes) {
      if (c === '"' && n === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\r' && n === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else field += c;
    }
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

function serializeCsvRfc4180(rows) {
  return '\uFEFF' + rows.map((r) => r.map((v) => {
    const s = String(v ?? '');
    return (s.includes(',') || s.includes('"') || s.includes('\n')) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\n') + '\n';
}

async function findShopeeReplacement(page, cleanName) {
  const searchUrl = `https://shopee.vn/search?keyword=${encodeURIComponent(cleanName)}&order=desc&sortBy=sales`;
  await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await randomDelay(2500, 4000);

  const candidates = await page.evaluate(() => {
    const links = Array.from(document.querySelectorAll('a[href*="-i."]')).slice(0, 5);
    return links.map((a) => ({
      title: (a.innerText || '').split('\n')[0].trim(),
      url: a.href.split('?')[0]
    }));
  });
  return candidates.filter((c) => c.url.includes('shopee.vn'));
}

async function runLinkAndStockGuard() {
  try {
    await fs.access(MASTER_CSV_PATH);
  } catch {
    console.log('>>> Chưa có file master_publish_schedule.csv để kiểm tra.');
    return;
  }

  const csvRaw = await fs.readFile(MASTER_CSV_PATH, 'utf-8');
  const rows = parseCsvRfc4180(csvRaw);
  if (rows.length < 2) return;

  const h = rows[0];
  const idxPid = h.indexOf('Product_ID');
  const idxName = h.indexOf('Clean_Name');
  const idxStatus = h.indexOf('Status');

  await fs.mkdir(ECOM_PROFILE_DIR, { recursive: true });
  const context = await chromium.launchPersistentContext(ECOM_PROFILE_DIR, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1366, height: 860 },
    args: ['--disable-blink-features=AutomationControlled']
  });

  const page = await context.newPage();
  const alerts = [];

  try {
    for (let r = 1; r < rows.length; r++) {
      const prodId = (rows[r][idxPid] || '').trim();
      const baseId = prodId.replace(/_v\d+$/, '');
      const status = (rows[r][idxStatus] || '').trim();
      if (!baseId || status.startsWith('STOCK_OUT')) continue;

      let rawJson = null;
      try {
        rawJson = JSON.parse(await fs.readFile(path.join(JOBS_DIR, baseId, '01_raw.json'), 'utf-8'));
      } catch {
        continue;
      }

      console.log(`>>> [Stock Guard] Kiểm tra tồn kho: ${rows[r][idxName]} (${prodId})`);

      let isOutOfStock = false;
      let reason = '';

      if (rawJson.platform === 'shopee') {
        let pdpData = null;
        const listener = async (res) => {
          if (res.url().includes('/api/v4/pdp/get_pc') && res.status() === 200) {
            const j = await res.json().catch(() => null);
            if (j?.data) pdpData = j.data;
          }
        };
        page.on('response', listener);
        await page.goto(rawJson.source_url, { waitUntil: 'domcontentloaded', timeout: 35000 });
        await randomDelay(2500, 4000);
        page.off('response', listener);

        const item = pdpData?.item || pdpData;
        const bodyText = await page.locator('body').innerText().catch(() => '');

        if (!item || item.stock === 0 || item.item_status === 'sold_out' || /Sản phẩm không tồn tại|Đã hết hàng/i.test(bodyText)) {
          isOutOfStock = true;
          reason = item?.stock === 0 ? 'Tồn kho về 0 (Sold Out)' : 'Sản phẩm bị ẩn hoặc xóa khỏi shop';
        }
      } else if (rawJson.platform === 'lazada') {
        await page.goto(rawJson.source_url, { waitUntil: 'domcontentloaded', timeout: 35000 });
        await randomDelay(2500, 3500);
        const bodyText = await page.locator('body').innerText().catch(() => '');
        if (/Hết hàng|Out of stock|Rất tiếc, sản phẩm này không còn/i.test(bodyText)) {
          isOutOfStock = true;
          reason = 'Sản phẩm Lazada hết hàng';
        }
      }

      if (isOutOfStock) {
        console.warn(`   ⚠️ CẢNH BÁO HẾT HÀNG [${prodId}]: ${reason}`);
        const replacements = rawJson.platform === 'shopee'
          ? await findShopeeReplacement(page, rows[r][idxName])
          : [];

        rows[r][idxStatus] = 'STOCK_OUT_REPLACE';
        alerts.push({
          checked_at: new Date().toISOString(),
          product_id: prodId,
          clean_name: rows[r][idxName],
          old_url: rawJson.source_url,
          reason,
          suggested_replacements: replacements
        });
      }
    }
  } finally {
    await context.close();
  }

  await fs.writeFile(MASTER_CSV_PATH, serializeCsvRfc4180(rows), 'utf-8');
  await fs.writeFile(ALERTS_JSON_PATH, JSON.stringify({ updated_at: new Date().toISOString(), alerts }, null, 2), 'utf-8');
  console.log(`\n✅ HOÀN TẤT KIỂM TRA TỒN KHO! Phát hiện ${alerts.length} sản phẩm hết hàng.`);
}

runLinkAndStockGuard().catch((err) => {
  console.error('[FATAL STOCK GUARD]:', err.message);
  process.exit(1);
});
