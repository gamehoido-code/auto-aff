import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');
const STORE_PATH = path.join(ROOT_DIR, 'config', 'gemini_keys.json');
const ENV_PATH = path.join(ROOT_DIR, '.env');

export function isRealKey(k) {
  if (typeof k !== 'string') return false;
  const trimmed = k.trim();
  return Boolean(trimmed && trimmed.length >= 10 && !trimmed.includes('DIEN_API_KEY'));
}

function maskKey(k) {
  const s = String(k || '').trim();
  if (s.length <= 10) return '****';
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

function syncActiveKeyToEnv(store) {
  const active = store.keys.find((k) => k.id === store.activeId && k.enabled)
    || store.keys.find((k) => k.enabled)
    || null;
  const activeKeyValue = active ? active.key : '';

  if (activeKeyValue) {
    process.env.GEMINI_API_KEY = activeKeyValue;
  } else {
    delete process.env.GEMINI_API_KEY;
  }

  try {
    let envContent = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf-8') : '';
    const line = `GEMINI_API_KEY="${activeKeyValue}"`;
    const regex = /^GEMINI_API_KEY=.*$/m;
    if (regex.test(envContent)) {
      envContent = envContent.replace(regex, line);
    } else {
      envContent += (envContent.endsWith('\n') || !envContent ? '' : '\n') + line + '\n';
    }
    fs.writeFileSync(ENV_PATH, envContent, 'utf-8');
  } catch {
    // Ignore .env sync error if read-only
  }
}

export function loadKeyStore() {
  let store = { activeId: null, keys: [] };
  if (fs.existsSync(STORE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf-8'));
      if (parsed && Array.isArray(parsed.keys)) {
        store = { activeId: parsed.activeId || null, keys: parsed.keys };
      }
    } catch {
      store = { activeId: null, keys: [] };
    }
  }

  if (store.keys.length === 0) {
    const seedRaw = [process.env.GEMINI_API_KEYS || '', process.env.GEMINI_API_KEY || '']
      .filter(Boolean)
      .join('\n');
    const candidates = seedRaw
      .split(/[\r\n,]+/)
      .map((s) => s.trim())
      .filter(isRealKey);

    const seen = new Set();
    candidates.forEach((key, idx) => {
      if (seen.has(key)) return;
      seen.add(key);
      store.keys.push({
        id: `gk_${Date.now()}_${idx}`,
        label: `Key #${store.keys.length + 1}`,
        key,
        enabled: true,
        createdAt: new Date().toISOString()
      });
    });

    if (store.keys.length > 0) {
      store.activeId = store.keys[0].id;
      saveKeyStore(store);
    }
  }

  return store;
}

export function saveKeyStore(store) {
  fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
  const activeExists = store.keys.some((k) => k.id === store.activeId && k.enabled);
  if (!activeExists) {
    const firstEnabled = store.keys.find((k) => k.enabled);
    store.activeId = firstEnabled ? firstEnabled.id : null;
  }
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf-8');
  syncActiveKeyToEnv(store);
  return store;
}

export function getOrderedEnabledKeys() {
  const store = loadKeyStore();
  const enabled = store.keys.filter((k) => k.enabled && isRealKey(k.key));
  const activeIdx = enabled.findIndex((k) => k.id === store.activeId);
  if (activeIdx > 0) {
    const [active] = enabled.splice(activeIdx, 1);
    enabled.unshift(active);
  }
  return enabled;
}

export function hasValidGeminiKey() {
  return getOrderedEnabledKeys().length > 0;
}

export function getPoolSummary() {
  const store = loadKeyStore();
  const enabledCount = store.keys.filter((k) => k.enabled && isRealKey(k.key)).length;
  return {
    total: store.keys.length,
    enabledCount,
    activeId: store.activeId,
    keys: store.keys.map((k) => ({
      id: k.id,
      label: k.label,
      masked: maskKey(k.key),
      enabled: Boolean(k.enabled),
      isActive: k.id === store.activeId && Boolean(k.enabled),
      createdAt: k.createdAt
    }))
  };
}

export function addKeysToPool(rawText, defaultLabel = '') {
  const store = loadKeyStore();
  const existingSet = new Set(store.keys.map((k) => k.key));
  const incoming = String(rawText || '')
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(isRealKey);

  let added = 0;
  let skipped = 0;
  for (const key of incoming) {
    if (existingSet.has(key)) {
      skipped++;
      continue;
    }
    existingSet.add(key);
    const id = `gk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const idx = store.keys.length + 1;
    const label = defaultLabel.trim()
      ? (incoming.length > 1 ? `${defaultLabel.trim()} #${added + 1}` : defaultLabel.trim())
      : `Key #${idx}`;
    store.keys.push({
      id,
      label,
      key,
      enabled: true,
      createdAt: new Date().toISOString()
    });
    if (!store.activeId) store.activeId = id;
    added++;
  }

  saveKeyStore(store);
  return { added, skipped, summary: getPoolSummary() };
}

export function setActiveKey(id) {
  const store = loadKeyStore();
  const target = store.keys.find((k) => k.id === id);
  if (!target) throw new Error('Không tìm thấy API Key');
  target.enabled = true;
  store.activeId = id;
  saveKeyStore(store);
  return getPoolSummary();
}

export function toggleKeyEnabled(id) {
  const store = loadKeyStore();
  const target = store.keys.find((k) => k.id === id);
  if (!target) throw new Error('Không tìm thấy API Key');
  target.enabled = !target.enabled;
  if (!target.enabled && store.activeId === id) {
    const next = store.keys.find((k) => k.enabled && k.id !== id);
    store.activeId = next ? next.id : null;
  } else if (target.enabled && !store.activeId) {
    store.activeId = id;
  }
  saveKeyStore(store);
  return getPoolSummary();
}

export function removeKeyFromPool(id) {
  const store = loadKeyStore();
  const idx = store.keys.findIndex((k) => k.id === id);
  if (idx === -1) throw new Error('Không tìm thấy API Key');
  store.keys.splice(idx, 1);
  if (store.activeId === id) {
    const next = store.keys.find((k) => k.enabled);
    store.activeId = next ? next.id : null;
  }
  saveKeyStore(store);
  return getPoolSummary();
}

export async function testKeyById(id) {
  const store = loadKeyStore();
  const target = store.keys.find((k) => k.id === id);
  if (!target) throw new Error('Không tìm thấy API Key');
  try {
    const ai = new GoogleGenAI({ apiKey: target.key });
    await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: 'ping'
    });
    return { ok: true, id, label: target.label };
  } catch (err) {
    return { ok: false, id, label: target.label, error: err?.message || String(err) };
  }
}

function isFailoverError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  const status = err?.status || err?.code;
  if ([401, 403, 429].includes(Number(status))) return true;
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate') ||
    msg.includes('api_key_invalid') ||
    msg.includes('api key not valid') ||
    msg.includes('permission_denied') ||
    msg.includes('403') ||
    msg.includes('401')
  );
}

export function createGeminiClient() {
  return {
    models: {
      async generateContent(params) {
        const pool = getOrderedEnabledKeys();
        if (pool.length === 0) {
          throw new Error('Không có Gemini API Key hợp lệ nào đang bật trong Pool.');
        }

        let lastErr;
        for (let i = 0; i < pool.length; i++) {
          const entry = pool[i];
          try {
            const client = new GoogleGenAI({ apiKey: entry.key });
            return await client.models.generateContent(params);
          } catch (err) {
            lastErr = err;
            if (isFailoverError(err) && i < pool.length - 1) {
              console.warn(`⚠️ [Gemini Pool] Key "${entry.label}" (${maskKey(entry.key)}) gặp lỗi quota/auth (${err.message}). Đang tự động chuyển sang Key dự phòng...`);
              continue;
            }
            throw err;
          }
        }
        throw lastErr;
      }
    }
  };
}
