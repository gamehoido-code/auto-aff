import { chromium } from 'playwright';
import fs from 'fs/promises';
import path from 'path';
import { spawnSync } from 'child_process';

const ECOM_PROFILE_DIR = path.resolve('./config/profiles/ecom');
const MASTER_CSV_PATH = path.resolve('./jobs/master_publish_schedule.csv');
const REPORT_JSON_DUMP = path.resolve('./jobs/latest_affiliate_stats.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randomDelay = (min, max) => sleep(Math.floor(Math.random() * (max - min + 1) + min));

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

async function fetchShopeeAffiliateConversions(daysBack = 30) {
  await fs.mkdir(ECOM_PROFILE_DIR, { recursive: true });

  const context = await chromium.launchPersistentContext(ECOM_PROFILE_DIR, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled']
  });

  const page = await context.newPage();
  const capturedConversions = [];

  page.on('response', async (response) => {
    const url = response.url();
    if (response.status() !== 200) return;

    if (url.includes('conversion_report') || url.includes('order_report') || url.includes('report/list')) {
      try {
        const json = await response.json();
        const list = json?.data?.list || json?.data?.conversions || json?.data?.orders || [];
        if (Array.isArray(list) && list.length > 0) {
          capturedConversions.push(...list);
        }
      } catch {
        // Ignore
      }
    }
  });

  try {
    console.log(`>>> [Stage 9] Đang truy cập Báo cáo chuyển đổi Shopee Affiliate (${daysBack} ngày qua)...`);
    await page.goto('https://affiliate.shopee.vn/report/conversion_report', {
      waitUntil: 'domcontentloaded',
      timeout: 45000
    });
    await randomDelay(3500, 5000);

    if (page.url().includes('login')) {
      throw new Error('Hết phiên đăng nhập Shopee Affiliate.');
    }

    for (let pageIdx = 1; pageIdx <= 5; pageIdx++) {
      await page.mouse.wheel(0, 800);
      await randomDelay(1000, 1500);

      const nextPageBtn = page.locator('li.ant-pagination-next:not(.ant-pagination-disabled) button').first();
      if (await nextPageBtn.isVisible({ timeout: 1500 })) {
        await nextPageBtn.click();
        await randomDelay(2000, 3000);
      } else {
        break;
      }
    }
  } finally {
    await context.close();
  }

  return capturedConversions;
}

function aggregateStatsByProduct(rawConversions) {
  const statsMap = new Map();

  for (const conv of rawConversions) {
    const statusStr = String(conv.order_status || conv.status || '').toUpperCase();
    if (statusStr.includes('CANCEL') || statusStr.includes('HUY') || statusStr === '4') continue;

    const itemsInOrder = Array.isArray(conv.items) && conv.items.length > 0
      ? conv.items
      : [{ item_id: conv.item_id, estimated_commission: conv.estimated_commission || conv.commission || 0 }];

    const sub1 = String(conv.sub_id1 || conv.utm_content || '').toLowerCase();
    const sub2 = String(conv.sub_id2 || '').toLowerCase();

    let channel = 'other';
    if (sub1.includes('reels') || sub2.includes('reels')) channel = 'reels';
    else if (sub1.includes('shorts') || sub2.includes('shorts')) channel = 'shorts';

    for (const item of itemsInOrder) {
      const rawItemId = String(item.item_id || '').trim();
      if (!rawItemId) continue;

      const productKey = `shp_${rawItemId}`;
      let commVnd = Number(item.estimated_commission || item.commission || conv.total_commission || 0);
      if (commVnd > 10000000) commVnd = Math.round(commVnd / 100000);

      if (!statsMap.has(productKey)) {
        statsMap.set(productKey, {
          product_id: productKey,
          reels_orders: 0,
          shorts_orders: 0,
          other_orders: 0,
          total_orders: 0,
          actual_commission_vnd: 0
        });
      }

      const record = statsMap.get(productKey);
      record.total_orders += 1;
      record.actual_commission_vnd += Math.round(commVnd);

      if (channel === 'reels') record.reels_orders += 1;
      else if (channel === 'shorts') record.shorts_orders += 1;
      else record.other_orders += 1;
    }
  }

  return statsMap;
}

async function runStage9(daysBack = 30) {
  try {
    await fs.access(MASTER_CSV_PATH);
  } catch {
    console.log('>>> Chưa có file master_publish_schedule.csv.');
    return;
  }

  const rawConversions = await fetchShopeeAffiliateConversions(daysBack);
  await fs.writeFile(REPORT_JSON_DUMP, JSON.stringify({ synced_at: new Date().toISOString(), count: rawConversions.length, raw: rawConversions }, null, 2), 'utf-8');

  const statsMap = aggregateStatsByProduct(rawConversions);
  const csvContent = await fs.readFile(MASTER_CSV_PATH, 'utf-8');
  const rows = parseCsvRfc4180(csvContent);
  if (rows.length < 2) return;

  const headers = rows[0];
  const trackingCols = [
    'Reels_Orders',
    'Shorts_Orders',
    'Total_Orders',
    'Actual_Commission_VND',
    'Winner_Channel',
    'Last_Synced_At'
  ];

  for (const colName of trackingCols) {
    if (!headers.includes(colName)) headers.push(colName);
  }

  const idxProductId = headers.indexOf('Product_ID');
  const idxStatus = headers.indexOf('Status');
  const idxReelsOrders = headers.indexOf('Reels_Orders');
  const idxShortsOrders = headers.indexOf('Shorts_Orders');
  const idxTotalOrders = headers.indexOf('Total_Orders');
  const idxActualComm = headers.indexOf('Actual_Commission_VND');
  const idxWinner = headers.indexOf('Winner_Channel');
  const idxSyncedAt = headers.indexOf('Last_Synced_At');

  const nowIso = new Date().toISOString().slice(0, 16).replace('T', ' ');

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    while (row.length < headers.length) row.push('');

    const prodId = (row[idxProductId] || '').trim();
    const stat = statsMap.get(prodId);

    if (stat) {
      let winner = 'TIE';
      if (stat.reels_orders > stat.shorts_orders) winner = 'FACEBOOK_REELS';
      else if (stat.shorts_orders > stat.reels_orders) winner = 'YOUTUBE_SHORTS';
      else if (stat.total_orders === 0) winner = 'NONE';

      row[idxReelsOrders] = stat.reels_orders;
      row[idxShortsOrders] = stat.shorts_orders;
      row[idxTotalOrders] = stat.total_orders;
      row[idxActualComm] = stat.actual_commission_vnd;
      row[idxWinner] = winner;
      row[idxSyncedAt] = nowIso;

      if (stat.total_orders > 0 && idxStatus !== -1 && row[idxStatus] !== 'WINNING_SCALED') {
        row[idxStatus] = 'WINNING_CONVERTING';
      }
    } else {
      row[idxReelsOrders] = row[idxReelsOrders] || '0';
      row[idxShortsOrders] = row[idxShortsOrders] || '0';
      row[idxTotalOrders] = row[idxTotalOrders] || '0';
      row[idxActualComm] = row[idxActualComm] || '0';
      row[idxWinner] = row[idxWinner] || 'NONE';
      row[idxSyncedAt] = nowIso;
    }
  }

  await fs.writeFile(MASTER_CSV_PATH, serializeCsvRfc4180(rows), 'utf-8');
  console.log(`\n✅ HOÀN TẤT STAGE 9! Đã đồng bộ số liệu vào: ${MASTER_CSV_PATH}`);

  if (process.env.GOOGLE_SHEET_ID) {
    spawnSync(process.execPath, [path.resolve('scripts/11_google_sheets_sync.mjs'), '--push-stats'], { stdio: 'inherit' });
  }
}

const daysArg = parseInt(process.argv[2], 10) || 30;
runStage9(daysArg).catch((err) => {
  console.error('[FATAL STAGE 9]:', err.message);
  process.exit(1);
});
