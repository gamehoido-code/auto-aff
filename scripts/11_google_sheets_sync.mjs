import { google } from 'googleapis';
import fs from 'fs/promises';
import path from 'path';
import { spawn } from 'child_process';
import 'dotenv/config';

const SHEET_ID = process.env.GOOGLE_SHEET_ID;
const TAB_NAME = process.env.GOOGLE_SHEET_TAB || 'Affiliate_Pipeline';
const SA_KEY_PATH = path.resolve(process.env.GOOGLE_SERVICE_ACCOUNT_PATH || './config/google-service-account.json');

const JOBS_DIR = path.resolve('./jobs');
const MASTER_CSV_PATH = path.join(JOBS_DIR, 'master_publish_schedule.csv');
const AFF_LINKS_MANIFEST = path.join(JOBS_DIR, '00_aff_links.json');

const SHEET_HEADERS = [
  'Source_URL',
  'Commission_Rate',
  'Voice_Name',
  'Publish_Mode',
  'Status',
  'Product_ID',
  'Clean_Name',
  'Price_VND',
  'Affiliate_Links',
  'Reels_Orders',
  'Shorts_Orders',
  'Total_Orders',
  'Actual_Commission_VND',
  'Winner_Channel',
  'Last_Synced_At'
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getSheetsClient() {
  if (!SHEET_ID) throw new Error('Thiếu GOOGLE_SHEET_ID trong file .env');
  await fs.access(SA_KEY_PATH);
  const auth = new google.auth.GoogleAuth({
    keyFile: SA_KEY_PATH,
    scopes: ['https://www.googleapis.com/auth/spreadsheets']
  });
  return google.sheets({ version: 'v4', auth });
}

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

function runNodeStep(scriptRelPath, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve(scriptRelPath), ...args], { stdio: 'inherit' });
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Script ${scriptRelPath} dừng với mã lỗi ${code}`));
    });
    child.on('error', reject);
  });
}

async function detectLatestJobId(beforeSet) {
  const entries = await fs.readdir(JOBS_DIR, { withFileTypes: true });
  const folders = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const newlyCreated = folders.filter((name) => !beforeSet.has(name));
  if (newlyCreated.length > 0) return newlyCreated[0];

  let latestId = null;
  let latestMtime = 0;
  for (const id of folders) {
    try {
      const stat = await fs.stat(path.join(JOBS_DIR, id, '01_raw.json'));
      if (stat.mtimeMs > latestMtime) {
        latestMtime = stat.mtimeMs;
        latestId = id;
      }
    } catch {
      // Ignore
    }
  }
  return latestId;
}

async function initSheetHeaders() {
  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: `${TAB_NAME}!A1:O1`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [SHEET_HEADERS] }
  });
  console.log(`✅ Đã khởi tạo 15 cột chuẩn trên tab "${TAB_NAME}" (A1:O1).`);
}

async function pushStatsToSheet() {
  try {
    await fs.access(MASTER_CSV_PATH);
  } catch {
    return;
  }

  const sheets = await getSheetsClient();
  const csvRaw = await fs.readFile(MASTER_CSV_PATH, 'utf-8');
  const csvRows = parseCsvRfc4180(csvRaw);
  if (csvRows.length < 2) return;

  const h = csvRows[0];
  const idxMap = {
    prodId: h.indexOf('Product_ID'),
    cleanName: h.indexOf('Clean_Name'),
    price: h.indexOf('Price_VND'),
    affUrl: h.indexOf('Affiliate_URL'),
    status: h.indexOf('Status'),
    reelsOrders: h.indexOf('Reels_Orders'),
    shortsOrders: h.indexOf('Shorts_Orders'),
    totalOrders: h.indexOf('Total_Orders'),
    actualComm: h.indexOf('Actual_Commission_VND'),
    winner: h.indexOf('Winner_Channel'),
    syncedAt: h.indexOf('Last_Synced_At')
  };

  const sheetRes = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${TAB_NAME}!A2:O`
  });
  const sheetRows = sheetRes.data.values || [];

  const rowNumberByProductId = new Map();
  sheetRows.forEach((row, idx) => {
    const pid = (row[5] || '').trim();
    if (pid) rowNumberByProductId.set(pid, idx + 2);
  });

  const batchUpdates = [];
  const rowsToAppend = [];
  const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');

  for (let r = 1; r < csvRows.length; r++) {
    const cRow = csvRows[r];
    const prodId = (cRow[idxMap.prodId] || '').trim();
    if (!prodId) continue;

    const statusVal = cRow[idxMap.status] || 'DONE';
    const cleanNameVal = cRow[idxMap.cleanName] || '';
    const priceVal = Number(cRow[idxMap.price] || 0);
    const affUrlVal = cRow[idxMap.affUrl] || '';
    const reelsVal = Number(cRow[idxMap.reelsOrders] || 0);
    const shortsVal = Number(cRow[idxMap.shortsOrders] || 0);
    const totalVal = Number(cRow[idxMap.totalOrders] || 0);
    const commVal = Number(cRow[idxMap.actualComm] || 0);
    const winnerVal = cRow[idxMap.winner] || 'NONE';
    const syncedVal = cRow[idxMap.syncedAt] || nowStr;

    const existingRowNum = rowNumberByProductId.get(prodId);

    if (existingRowNum) {
      batchUpdates.push({
        range: `${TAB_NAME}!E${existingRowNum}:O${existingRowNum}`,
        values: [[
          statusVal,
          prodId,
          cleanNameVal,
          priceVal,
          affUrlVal,
          reelsVal,
          shortsVal,
          totalVal,
          commVal,
          winnerVal,
          syncedVal
        ]]
      });
    } else {
      rowsToAppend.push([
        '(Variant Auto-Scaled)',
        '',
        '',
        '',
        statusVal,
        prodId,
        cleanNameVal,
        priceVal,
        affUrlVal,
        reelsVal,
        shortsVal,
        totalVal,
        commVal,
        winnerVal,
        syncedVal
      ]);
    }
  }

  if (batchUpdates.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SHEET_ID,
      requestBody: { valueInputOption: 'USER_ENTERED', data: batchUpdates }
    });
  }

  if (rowsToAppend.length > 0) {
    await sheets.spreadsheets.values.append({
      spreadsheetId: SHEET_ID,
      range: `${TAB_NAME}!A:O`,
      valueInputOption: 'USER_ENTERED',
      requestBody: { values: rowsToAppend }
    });
  }

  console.log(`✅ [Outbound Sync] Đã cập nhật ${batchUpdates.length} dòng & thêm ${rowsToAppend.length} dòng biến thể lên Google Sheet.`);
}

async function pullNewRowsAndExecute(autoFlow = false) {
  const sheets = await getSheetsClient();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${TAB_NAME}!A2:O`
  });

  const rows = res.data.values || [];
  const queue = [];

  rows.forEach((row, idx) => {
    const sourceUrl = (row[0] || '').trim();
    const status = (row[4] || '').trim().toUpperCase();
    if (sourceUrl.startsWith('http') && status === 'NEW') {
      queue.push({
        rowNum: idx + 2,
        sourceUrl,
        commission: (row[1] || '0.08').trim(),
        voice: (row[2] || 'Aoede').trim(),
        publishMode: (row[3] || 'schedule').trim().toLowerCase()
      });
    }
  });

  if (queue.length === 0) return 0;

  await fs.mkdir(JOBS_DIR, { recursive: true });

  for (const job of queue) {
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID,
      range: `${TAB_NAME}!E${job.rowNum}`,
      valueInputOption: 'USER_ENTERED',
      requestBody: { values: [['PROCESSING']] }
    });

    try {
      await runNodeStep('scripts/00_generate_aff_links.mjs', [job.sourceUrl]);
      const affManifest = JSON.parse(await fs.readFile(AFF_LINKS_MANIFEST, 'utf-8'));
      const linkInfo = affManifest.items?.[0] || {};
      const defaultAffUrl = linkInfo.default_affiliate_url || job.sourceUrl;

      const existingEntries = await fs.readdir(JOBS_DIR, { withFileTypes: true });
      const beforeSet = new Set(existingEntries.filter((e) => e.isDirectory()).map((e) => e.name));

      await runNodeStep('scripts/01_ingest_product.mjs', [job.sourceUrl, defaultAffUrl]);
      const productId = await detectLatestJobId(beforeSet);
      if (!productId) throw new Error('Không lấy được Product_ID sau Stage 1.');

      const rawJsonPath = path.join(JOBS_DIR, productId, '01_raw.json');
      const rawJson = JSON.parse(await fs.readFile(rawJsonPath, 'utf-8'));
      rawJson.links_by_channel = linkInfo.links_by_channel || {};
      await fs.writeFile(rawJsonPath, JSON.stringify(rawJson, null, 2), 'utf-8');

      await Promise.all([
        runNodeStep('scripts/02_audit_product.mjs', [productId]),
        runNodeStep('scripts/03_policy_gate.mjs', [productId, job.commission])
      ]);

      await runNodeStep('scripts/04_generate_script_tts.mjs', [productId, job.voice]);

      await Promise.all([
        runNodeStep('scripts/05_generate_visuals.mjs', [productId]),
        runNodeStep('scripts/07_package_metadata.mjs', [productId])
      ]);

      if (autoFlow) {
        await runNodeStep('scripts/05b_auto_google_flow.mjs', [productId]);
      }
      await runNodeStep('remotion/render.mjs', [productId]);

      if (['draft', 'schedule', 'publish'].includes(job.publishMode)) {
        await runNodeStep('scripts/08_auto_publish.mjs', [productId, '--mode', job.publishMode]);
      }

      const linkSummary = `Reels: ${linkInfo.links_by_channel?.reels || defaultAffUrl} | Shorts: ${linkInfo.links_by_channel?.shorts || defaultAffUrl}`;
      const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');

      await sheets.spreadsheets.values.update({
        spreadsheetId: SHEET_ID,
        range: `${TAB_NAME}!E${job.rowNum}:O${job.rowNum}`,
        valueInputOption: 'USER_ENTERED',
        requestBody: {
          values: [[
            'DONE',
            productId,
            rawJson.raw_title.slice(0, 80),
            rawJson.price_min,
            linkSummary,
            0,
            0,
            0,
            0,
            'NONE',
            nowStr
          ]]
        }
      });
    } catch (err) {
      await sheets.spreadsheets.values.update({
        spreadsheetId: SHEET_ID,
        range: `${TAB_NAME}!E${job.rowNum}:O${job.rowNum}`,
        valueInputOption: 'USER_ENTERED',
        requestBody: {
          values: [[`ERROR: ${err.message.slice(0, 100)}`, '', '', '', '', '', '', '', '', '', new Date().toISOString()]]
        }
      });
    }
  }

  return queue.length;
}

async function runDaemonLoop(intervalSec = 120, autoFlow = false) {
  console.log(`🔄 [Google Sheets Daemon] Đang theo dõi Sheet "${TAB_NAME}" mỗi ${intervalSec} giây...`);
  while (true) {
    try {
      await pullNewRowsAndExecute(autoFlow);
      await pushStatsToSheet();
    } catch (err) {
      console.error('[Daemon Error]:', err.message);
    }
    await sleep(intervalSec * 1000);
  }
}

const args = process.argv.slice(2);
const autoFlowFlag = args.includes('--auto-flow');

if (args.includes('--init-headers')) {
  initSheetHeaders().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
} else if (args.includes('--push-stats')) {
  pushStatsToSheet().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
} else if (args.includes('--daemon')) {
  const secIdx = args.indexOf('--interval');
  const sec = secIdx !== -1 ? parseInt(args[secIdx + 1], 10) || 120 : 120;
  runDaemonLoop(sec, autoFlowFlag);
} else {
  (async () => {
    await pullNewRowsAndExecute(autoFlowFlag);
    await pushStatsToSheet();
  })().catch((e) => {
    console.error('[FATAL STAGE 11]:', e.message);
    process.exit(1);
  });
}
