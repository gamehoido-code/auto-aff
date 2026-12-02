import http from 'http';
import fs from 'fs/promises';
import { createReadStream, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import dotenv from 'dotenv';
import { synthesizeConsistentTTS, getAudioDurationSec } from '../scripts/lib/tts_engine.mjs';
import {
  createGeminiClient,
  hasValidGeminiKey,
  getPoolSummary,
  addKeysToPool,
  setActiveKey,
  toggleKeyEnabled,
  removeKeyFromPool,
  testKeyById
} from '../scripts/lib/gemini_pool.mjs';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_HTML = path.join(__dirname, 'public', 'index.html');
const ENV_PATH = path.join(ROOT_DIR, '.env');
const LINKS_PATH = path.join(ROOT_DIR, 'links.txt');
const PORT = Number(process.env.DASHBOARD_PORT || 3333);
const JOBS_DIR = path.join(ROOT_DIR, 'jobs');
const PROFILES_DIR = path.join(ROOT_DIR, 'config', 'profiles');

const tasks = new Map();
const taskQueue = [];
let activeSerialTaskId = null;
let daemonTaskId = null;

const VIDEO_CHANNELS = ['tiktok', 'facebook_reels', 'youtube_shorts'];
const SERIAL_ACTIONS = new Set([
  'run', 'batch', 'render', 'publish', 'setup',
  'login-ecom', 'login-google', 'login-tiktok',
  'sheet-sync', 'optimize', 'guard-stock'
]);
const GEMINI_REQUIRED_ACTIONS = new Set(['run', 'batch', 'sheet-sync', 'daemon-start', 'optimize']);

function collectJobVideos(outDir, jobId) {
  const videos = {};
  for (const ch of VIDEO_CHANNELS) {
    const fname = `${jobId}_${ch}.mp4`;
    if (existsSync(path.join(outDir, fname))) {
      videos[ch] = `/files/${jobId}/final_output/${fname}`;
    }
  }
  return videos;
}

function getAiClient() {
  if (!hasValidGeminiKey()) return null;
  return createGeminiClient();
}

async function readJsonSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(await fs.readFile(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function pushTaskLog(task, line) {
  const entry = `[${new Date().toLocaleTimeString('vi-VN')}] ${line}`;
  task.logs.push(entry);
  if (task.logs.length > 500) task.logs.shift();
  for (const client of task.clients) {
    client.write(`data: ${JSON.stringify({ type: 'log', line: entry })}\n\n`);
  }
}

function broadcastTaskStatus(task) {
  for (const client of task.clients) {
    client.write(`data: ${JSON.stringify({ type: 'status', status: task.status, exitCode: task.exitCode })}\n\n`);
  }
}

function processNextQueuedTask() {
  if (activeSerialTaskId) return;
  while (taskQueue.length > 0) {
    const nextId = taskQueue.shift();
    const nextTask = tasks.get(nextId);
    if (nextTask && nextTask.status === 'queued') {
      startTaskProcess(nextTask);
      return;
    }
  }
}

function startTaskProcess(task) {
  task.status = 'running';
  if (task.serial) activeSerialTaskId = task.id;
  pushTaskLog(task, `▶ Khởi chạy: ${task.command}`);
  broadcastTaskStatus(task);

  const child = spawn(process.execPath, [path.join(ROOT_DIR, task.scriptRelPath), ...task.args], {
    cwd: ROOT_DIR,
    env: { ...process.env }
  });
  task.child = child;

  child.stdout.on('data', (chunk) => {
    chunk.toString().split(/\r?\n/).filter(Boolean).forEach((l) => pushTaskLog(task, l));
  });
  child.stderr.on('data', (chunk) => {
    chunk.toString().split(/\r?\n/).filter(Boolean).forEach((l) => pushTaskLog(task, `⚠️ ${l}`));
  });
  child.on('close', (code) => {
    if (task.status !== 'stopped') {
      task.status = code === 0 ? 'done' : 'failed';
    }
    task.exitCode = code;
    task.endedAt = new Date().toISOString();
    task.child = null;
    if (daemonTaskId === task.id) daemonTaskId = null;
    if (activeSerialTaskId === task.id) activeSerialTaskId = null;
    pushTaskLog(task, task.status === 'stopped' ? '⏹ Tác vụ đã dừng.' : (code === 0 ? '✅ Hoàn tất tác vụ.' : `❌ Tác vụ kết thúc với mã lỗi ${code}.`));
    broadcastTaskStatus(task);
    if (task.serial) processNextQueuedTask();
  });
  child.on('error', (err) => {
    task.status = 'failed';
    task.endedAt = new Date().toISOString();
    task.child = null;
    if (daemonTaskId === task.id) daemonTaskId = null;
    if (activeSerialTaskId === task.id) activeSerialTaskId = null;
    pushTaskLog(task, `❌ Lỗi khởi chạy: ${err.message}`);
    broadcastTaskStatus(task);
    if (task.serial) processNextQueuedTask();
  });
}

function createTask(type, label, scriptRelPath, args = [], opts = {}) {
  const id = `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const serial = Boolean(opts.serial);
  const task = {
    id,
    type,
    label,
    scriptRelPath,
    args,
    serial,
    command: `node ${scriptRelPath} ${args.join(' ')}`,
    status: 'queued',
    startedAt: new Date().toISOString(),
    endedAt: null,
    exitCode: null,
    logs: [],
    clients: new Set(),
    child: null
  };

  tasks.set(id, task);

  if (serial && activeSerialTaskId) {
    taskQueue.push(id);
    pushTaskLog(task, `⏳ Đang chờ trong hàng đợi (vị trí #${taskQueue.length}) để tránh xung đột Chrome/Remotion...`);
  } else {
    startTaskProcess(task);
  }

  return task;
}

async function regenerateShotsBatch(productId, edits) {
  const ai = getAiClient();
  if (!ai) throw new Error('Thiếu GEMINI_API_KEY hợp lệ trong .env. Hãy cấu hình ở tab Cài đặt.');
  if (!Array.isArray(edits) || edits.length === 0) throw new Error('Không có Shot nào được chỉnh sửa.');

  const jobDir = path.join(JOBS_DIR, productId);
  const scriptPath = path.join(jobDir, '04_script_audio.json');
  const visualPath = path.join(jobDir, '05_prompts_clips.json');

  const scriptData = JSON.parse(await fs.readFile(scriptPath, 'utf-8'));
  const visualData = existsSync(visualPath) ? JSON.parse(await fs.readFile(visualPath, 'utf-8')) : null;

  for (const edit of edits) {
    const shot = scriptData.shots.find((s) => s.shot_id === Number(edit.shotId));
    if (!shot) throw new Error(`Không tìm thấy Shot ${edit.shotId}`);

    shot.voiceover_text = edit.voiceover;
    shot.on_screen_text = edit.onScreen;

    await synthesizeConsistentTTS(ai, edit.voiceover, shot.audio_file, {
      voiceName: scriptData.voice_name || 'Aoede',
      accent: scriptData.tts_accent,
      style: scriptData.tts_style
    });
    shot.exact_duration_sec = await getAudioDurationSec(shot.audio_file, edit.voiceover);
  }

  let cursor = 0;
  for (const s of scriptData.shots) {
    s.start_sec = +cursor.toFixed(3);
    cursor += s.exact_duration_sec;
  }
  scriptData.total_duration_sec = +cursor.toFixed(3);
  await fs.writeFile(scriptPath, JSON.stringify(scriptData, null, 2), 'utf-8');

  if (visualData) {
    visualData.total_duration_sec = scriptData.total_duration_sec;
    for (const s of scriptData.shots) {
      const vShot = visualData.shots.find((v) => v.shot_id === s.shot_id);
      if (vShot) {
        vShot.voiceover_text = s.voiceover_text;
        vShot.on_screen_text = s.on_screen_text;
        vShot.exact_duration_sec = s.exact_duration_sec;
        vShot.start_sec = s.start_sec;
      }
    }
    await fs.writeFile(visualPath, JSON.stringify(visualData, null, 2), 'utf-8');
  }

  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT_DIR, 'remotion/render.mjs'), productId], {
      cwd: ROOT_DIR,
      stdio: 'inherit'
    });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Render lỗi mã ${code}`))));
  });
}

async function regenerateSingleShotAudio(productId, shotId, newVoiceover, newOnScreen) {
  return regenerateShotsBatch(productId, [{ shotId, voiceover: newVoiceover, onScreen: newOnScreen }]);
}

async function getProfileStatus(name) {
  const dir = path.join(PROFILES_DIR, name);
  if (!existsSync(dir)) return false;
  const entries = await fs.readdir(dir);
  return entries.some((f) => f !== '.gitkeep');
}

async function getSystemStatus() {
  const geminiPool = getPoolSummary();
  const apiKey = process.env.GEMINI_API_KEY || '';
  const apiKeyConfigured = hasValidGeminiKey();
  const activeEntry = geminiPool.keys.find((k) => k.isActive);
  const saPath = process.env.GOOGLE_SERVICE_ACCOUNT_PATH || './config/google-service-account.json';
  const saFullPath = path.resolve(ROOT_DIR, saPath);

  const sfxDir = path.join(ROOT_DIR, 'config', 'sfx');
  const sfxReady = ['whoosh.wav', 'pop.wav', 'ding.wav'].every((f) => existsSync(path.join(sfxDir, f)));

  let linksText = '';
  if (existsSync(LINKS_PATH)) {
    linksText = await fs.readFile(LINKS_PATH, 'utf-8');
  }

  return {
    env: {
      GEMINI_API_KEY_MASKED: activeEntry ? activeEntry.masked : (apiKeyConfigured ? `${apiKey.slice(0, 6)}...${apiKey.slice(-4)}` : ''),
      GEMINI_API_KEY_CONFIGURED: apiKeyConfigured,
      GOOGLE_SHEET_ID: process.env.GOOGLE_SHEET_ID || '',
      GOOGLE_SHEET_TAB: process.env.GOOGLE_SHEET_TAB || 'Affiliate_Pipeline',
      GOOGLE_SERVICE_ACCOUNT_PATH: saPath,
      GOOGLE_SERVICE_ACCOUNT_EXISTS: existsSync(saFullPath),
      TTS_VOICE_LOCK: process.env.TTS_VOICE_LOCK || '',
      TTS_ACCENT: process.env.TTS_ACCENT || 'neutral',
      TTS_STYLE_PRESET: process.env.TTS_STYLE_PRESET || 'koc_steady',
      TTS_TEMPERATURE: process.env.TTS_TEMPERATURE || '0.15'
    },
    geminiPool,
    profiles: {
      ecom: await getProfileStatus('ecom'),
      google: await getProfileStatus('google'),
      tiktok: await getProfileStatus('tiktok')
    },
    sfxReady,
    linksText,
    daemonRunning: Boolean(daemonTaskId && tasks.get(daemonTaskId)?.status === 'running'),
    daemonTaskId,
    queueLength: taskQueue.filter((id) => tasks.get(id)?.status === 'queued').length,
    activeSerialTaskId
  };
}

async function updateEnvAndLinks({ GEMINI_API_KEY, GOOGLE_SHEET_ID, GOOGLE_SHEET_TAB, GOOGLE_SERVICE_ACCOUNT_PATH, TTS_VOICE_LOCK, TTS_ACCENT, TTS_STYLE_PRESET, TTS_TEMPERATURE, linksText }) {
  let envContent = existsSync(ENV_PATH) ? await fs.readFile(ENV_PATH, 'utf-8') : '';
  const updates = { GEMINI_API_KEY, GOOGLE_SHEET_ID, GOOGLE_SHEET_TAB, GOOGLE_SERVICE_ACCOUNT_PATH, TTS_VOICE_LOCK, TTS_ACCENT, TTS_STYLE_PRESET, TTS_TEMPERATURE };

  for (const [k, v] of Object.entries(updates)) {
    if (typeof v !== 'string') continue;
    const trimmed = v.trim();
    if (!trimmed && k !== 'TTS_VOICE_LOCK') continue;
    process.env[k] = trimmed;
    const regex = new RegExp(`^${k}=.*$`, 'm');
    const line = `${k}="${trimmed}"`;
    if (regex.test(envContent)) {
      envContent = envContent.replace(regex, line);
    } else {
      envContent += (envContent.endsWith('\n') || !envContent ? '' : '\n') + line + '\n';
    }
  }
  await fs.writeFile(ENV_PATH, envContent, 'utf-8');

  if (typeof linksText === 'string') {
    await fs.writeFile(LINKS_PATH, linksText, 'utf-8');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  try {
    if (url.pathname === '/') {
      const html = await fs.readFile(PUBLIC_HTML, 'utf-8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    if (url.pathname === '/api/system-status' && req.method === 'GET') {
      return sendJson(res, 200, await getSystemStatus());
    }

    if (url.pathname === '/api/settings' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.GEMINI_API_KEY === 'string' && body.GEMINI_API_KEY.trim()) {
        addKeysToPool(body.GEMINI_API_KEY);
      }
      await updateEnvAndLinks(body);
      return sendJson(res, 200, { ok: true, status: await getSystemStatus() });
    }

    if (url.pathname === '/api/gemini-keys/add' && req.method === 'POST') {
      const { keysText, label } = await readBody(req);
      const result = addKeysToPool(keysText, label || '');
      if (result.added === 0 && result.skipped === 0) {
        return sendJson(res, 400, { error: 'Không tìm thấy API Key hợp lệ nào (cần tối thiểu 10 ký tự).' });
      }
      return sendJson(res, 200, { ok: true, ...result, status: await getSystemStatus() });
    }

    if (url.pathname.startsWith('/api/gemini-keys/') && req.method === 'POST') {
      const parts = url.pathname.replace('/api/gemini-keys/', '').split('/');
      const keyId = decodeURIComponent(parts[0] || '');
      const action = parts[1];
      if (action === 'activate') {
        const pool = setActiveKey(keyId);
        return sendJson(res, 200, { ok: true, geminiPool: pool, status: await getSystemStatus() });
      }
      if (action === 'toggle') {
        const pool = toggleKeyEnabled(keyId);
        return sendJson(res, 200, { ok: true, geminiPool: pool, status: await getSystemStatus() });
      }
      if (action === 'test') {
        const result = await testKeyById(keyId);
        return sendJson(res, 200, result);
      }
    }

    if (url.pathname.startsWith('/api/gemini-keys/') && req.method === 'DELETE') {
      const keyId = decodeURIComponent(url.pathname.replace('/api/gemini-keys/', ''));
      const pool = removeKeyFromPool(keyId);
      return sendJson(res, 200, { ok: true, geminiPool: pool, status: await getSystemStatus() });
    }

    if (url.pathname === '/api/jobs' && req.method === 'GET') {
      await fs.mkdir(JOBS_DIR, { recursive: true });
      const entries = await fs.readdir(JOBS_DIR, { withFileTypes: true });
      const jobs = [];
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const jobDir = path.join(JOBS_DIR, e.name);
        const raw = await readJsonSafe(path.join(jobDir, '01_raw.json'));
        const script = await readJsonSafe(path.join(jobDir, '04_script_audio.json'));
        const policy = await readJsonSafe(path.join(jobDir, '03_compliance.json'));
        const outDir = path.join(jobDir, 'final_output');
        const videos = collectJobVideos(outDir, e.name);

        const stat = await fs.stat(jobDir);
        jobs.push({
          id: e.name,
          clean_name: script?.clean_name || raw?.product_name || e.name,
          total_duration_sec: script?.total_duration_sec || 0,
          platform: raw?.platform || 'unknown',
          price: raw?.price || null,
          policy_status: policy?.status || null,
          stages: {
            raw: Boolean(raw),
            audit: existsSync(path.join(jobDir, '02_audit.json')),
            policy: Boolean(policy),
            script: Boolean(script),
            visuals: existsSync(path.join(jobDir, '05_prompts_clips.json')),
            rendered: Object.keys(videos).length > 0
          },
          videos,
          updatedAt: stat.mtimeMs
        });
      }
      jobs.sort((a, b) => b.updatedAt - a.updatedAt);

      const alertFile = await readJsonSafe(path.join(JOBS_DIR, 'stock_alerts.json'));
      return sendJson(res, 200, { jobs, alerts: alertFile?.alerts || [] });
    }

    if (url.pathname.startsWith('/api/jobs/') && req.method === 'GET') {
      const id = decodeURIComponent(url.pathname.replace('/api/jobs/', ''));
      const jobDir = path.resolve(JOBS_DIR, id);
      if (!jobDir.startsWith(JOBS_DIR) || !existsSync(jobDir)) {
        return sendJson(res, 404, { error: 'Không tìm thấy Job' });
      }
      const raw = await readJsonSafe(path.join(jobDir, '01_raw.json'));
      const audit = await readJsonSafe(path.join(jobDir, '02_audit.json'));
      const policy = await readJsonSafe(path.join(jobDir, '03_compliance.json'));
      const script = await readJsonSafe(path.join(jobDir, '04_script_audio.json'));
      const visuals = await readJsonSafe(path.join(jobDir, '05_prompts_clips.json'));
      const metadata = await readJsonSafe(path.join(jobDir, 'final_output', '07_metadata.json'));
      const videos = collectJobVideos(path.join(jobDir, 'final_output'), id);

      return sendJson(res, 200, {
        id,
        clean_name: script?.clean_name || raw?.product_name || id,
        total_duration_sec: script?.total_duration_sec || 0,
        shots: script?.shots || [],
        raw,
        audit,
        policy,
        visuals,
        metadata,
        videos,
        hasQaBoard: existsSync(path.join(jobDir, 'qa_board.html')),
        hasPublishPack: existsSync(path.join(jobDir, 'final_output', 'publish_pack.md'))
      });
    }

    if (url.pathname.startsWith('/api/jobs/') && req.method === 'DELETE') {
      const id = decodeURIComponent(url.pathname.replace('/api/jobs/', ''));
      const jobDir = path.resolve(JOBS_DIR, id);
      if (!jobDir.startsWith(JOBS_DIR) || jobDir === JOBS_DIR || !existsSync(jobDir)) {
        return sendJson(res, 404, { error: 'Job không hợp lệ' });
      }
      await fs.rm(jobDir, { recursive: true, force: true });
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname === '/api/rerender-shot' && req.method === 'POST') {
      const { productId, shotId, voiceover, onScreen } = await readBody(req);
      await regenerateSingleShotAudio(productId, shotId, voiceover, onScreen);
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname === '/api/rerender-batch' && req.method === 'POST') {
      const { productId, edits } = await readBody(req);
      await regenerateShotsBatch(productId, edits);
      return sendJson(res, 200, { ok: true, count: edits.length });
    }

    if (url.pathname === '/api/tasks' && req.method === 'GET') {
      const list = Array.from(tasks.values())
        .map(({ id, type, label, command, serial, status, startedAt, endedAt, exitCode, logs }) => ({
          id, type, label, command, serial, status, startedAt, endedAt, exitCode, logs: logs.slice(-100)
        }))
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      return sendJson(res, 200, {
        tasks: list,
        queueLength: taskQueue.filter((id) => tasks.get(id)?.status === 'queued').length,
        activeSerialTaskId
      });
    }

    if (url.pathname.startsWith('/api/tasks/') && url.pathname.endsWith('/stream')) {
      const id = url.pathname.replace('/api/tasks/', '').replace('/stream', '');
      const task = tasks.get(id);
      if (!task) return sendJson(res, 404, { error: 'Task không tồn tại' });

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      for (const line of task.logs) {
        res.write(`data: ${JSON.stringify({ type: 'log', line })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ type: 'status', status: task.status, exitCode: task.exitCode })}\n\n`);
      task.clients.add(res);
      req.on('close', () => task.clients.delete(res));
      return;
    }

    if (url.pathname.startsWith('/api/tasks/') && url.pathname.endsWith('/stop') && req.method === 'POST') {
      const id = url.pathname.replace('/api/tasks/', '').replace('/stop', '');
      const task = tasks.get(id);
      if (!task) return sendJson(res, 404, { error: 'Task không tồn tại' });
      if (task.status === 'queued') {
        const qIdx = taskQueue.indexOf(id);
        if (qIdx !== -1) taskQueue.splice(qIdx, 1);
        task.status = 'stopped';
        task.endedAt = new Date().toISOString();
        pushTaskLog(task, '⏹ Đã hủy khỏi hàng đợi.');
        broadcastTaskStatus(task);
      } else if (task.child) {
        task.status = 'stopped';
        task.endedAt = new Date().toISOString();
        if (daemonTaskId === id) daemonTaskId = null;
        if (activeSerialTaskId === id) activeSerialTaskId = null;
        task.child.kill('SIGTERM');
        processNextQueuedTask();
      }
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname === '/api/tasks/run' && req.method === 'POST') {
      const body = await readBody(req);
      const { action } = body;

      if (GEMINI_REQUIRED_ACTIONS.has(action) && !getAiClient()) {
        return sendJson(res, 400, {
          error: 'Thiếu GEMINI_API_KEY hợp lệ trong .env. Hãy cấu hình tại tab Cấu hình & Đăng nhập trước khi chạy.',
          code: 'MISSING_API_KEY'
        });
      }

      const serial = SERIAL_ACTIONS.has(action);
      let task;

      switch (action) {
        case 'run': {
          const args = ['run'];
          if (body.url) args.push(body.url.trim());
          if (body.resumeId) args.push('--resume', body.resumeId);
          if (body.affUrl) args.push('--aff-url', body.affUrl.trim());
          if (body.commission) args.push('--commission', String(body.commission));
          if (body.voice) args.push('--voice', body.voice);
          if (body.publishMode) args.push('--publish-mode', body.publishMode);
          if (body.autoFlow) args.push('--auto-flow');
          if (body.skipAff) args.push('--skip-aff');
          if (body.force) args.push('--force');
          task = createTask('run', `Pipeline: ${body.resumeId || body.url}`, 'affiliate-cli.mjs', args, { serial });
          break;
        }
        case 'batch': {
          if (typeof body.urlsText === 'string') {
            await fs.writeFile(LINKS_PATH, body.urlsText, 'utf-8');
          }
          const args = ['batch', './links.txt'];
          if (body.commission) args.push('--commission', String(body.commission));
          if (body.voice) args.push('--voice', body.voice);
          if (body.publishMode) args.push('--publish-mode', body.publishMode);
          if (body.autoFlow) args.push('--auto-flow');
          task = createTask('batch', 'Chạy hàng loạt (links.txt)', 'affiliate-cli.mjs', args, { serial });
          break;
        }
        case 'setup':
          task = createTask('setup', 'Thiết lập & Đăng nhập 3 Profile', 'affiliate-cli.mjs', ['setup'], { serial });
          break;
        case 'login-ecom':
          task = createTask('login', 'Đăng nhập Sàn TMĐT (Ecom)', 'scripts/00_generate_aff_links.mjs', ['--login'], { serial });
          break;
        case 'login-google':
          task = createTask('login', 'Đăng nhập Google Flow & YouTube', 'scripts/05b_auto_google_flow.mjs', ['--login'], { serial });
          break;
        case 'login-tiktok':
          task = createTask('login', 'Đăng nhập TikTok Studio', 'scripts/08_auto_publish.mjs', ['--login'], { serial });
          break;
        case 'init-sfx':
          task = createTask('init-sfx', 'Khởi tạo bộ âm thanh SFX', 'scripts/init_sfx_pack.mjs', [], { serial });
          break;
        case 'sheet-init':
          task = createTask('sheet-init', 'Khởi tạo Header Google Sheets', 'scripts/11_google_sheets_sync.mjs', ['--init-headers'], { serial });
          break;
        case 'sheet-sync':
          task = createTask('sheet-sync', 'Đồng bộ Google Sheets ngay', 'affiliate-cli.mjs', body.autoFlow ? ['sheet-sync', '--auto-flow'] : ['sheet-sync'], { serial });
          break;
        case 'daemon-start': {
          if (daemonTaskId && tasks.get(daemonTaskId)?.status === 'running') {
            return sendJson(res, 400, { error: 'Daemon đang chạy rồi.' });
          }
          const args = ['daemon', '--interval', String(body.interval || 120)];
          if (body.autoFlow) args.push('--auto-flow');
          task = createTask('daemon', `Google Sheets Daemon (${body.interval || 120}s)`, 'affiliate-cli.mjs', args, { serial: false });
          daemonTaskId = task.id;
          break;
        }
        case 'optimize':
          task = createTask('optimize', `Tối ưu & Nhân bản Video (${body.days || 30} ngày)`, 'affiliate-cli.mjs', [
            'optimize', '--days', String(body.days || 30), '--publish-mode', body.publishMode || 'schedule'
          ], { serial });
          break;
        case 'guard-stock':
          task = createTask('guard-stock', 'Kiểm tra Tồn kho & Link Affiliate', 'scripts/12_link_stock_guard.mjs', [], { serial });
          break;
        case 'render':
          task = createTask('render', `Render Remotion: ${body.productId}`, 'remotion/render.mjs', [body.productId], { serial });
          break;
        case 'publish':
          task = createTask('publish', `Đăng video (${body.mode || 'draft'}): ${body.productId}`, 'scripts/08_auto_publish.mjs', [
            body.productId, '--mode', body.mode || 'draft'
          ], { serial });
          break;
        default:
          return sendJson(res, 400, { error: `Action không hỗ trợ: ${action}` });
      }

      return sendJson(res, 200, { ok: true, taskId: task.id, status: task.status });
    }

    if (url.pathname.startsWith('/files/')) {
      const relPath = decodeURIComponent(url.pathname.replace('/files/', ''));
      const fullPath = path.resolve(JOBS_DIR, relPath);
      if (!fullPath.startsWith(JOBS_DIR) || !existsSync(fullPath)) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const ext = path.extname(fullPath).toLowerCase();
      const mimeMap = {
        '.wav': 'audio/wav',
        '.mp3': 'audio/mpeg',
        '.mp4': 'video/mp4',
        '.html': 'text/html; charset=utf-8',
        '.md': 'text/plain; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.webp': 'image/webp'
      };
      res.writeHead(200, { 'Content-Type': mimeMap[ext] || 'application/octet-stream' });
      return createReadStream(fullPath).pipe(res);
    }

    res.writeHead(404);
    res.end('Not found');
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`\n🎛️  AffiliateFlow Local Dashboard đang chạy tại: http://localhost:${PORT}`);
});
