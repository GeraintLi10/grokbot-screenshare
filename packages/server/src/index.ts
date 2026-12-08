import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { MemorySnapshot } from '@liora/core';
import { DEFAULT_XAI_VOICES, listXaiVoices } from '@liora/adapters';
import {
  ConfigStore,
  PRIVATE_MEMORY_DB_PATH,
  PRIVATE_MEMORY_KEY_PATH,
  WEB_DIST_DIR,
} from './config-store.js';
import { MemoryStore } from './memory-store.js';
import { compressRecentTurns } from './memory-compress.js';
import { analyzeScreenFrame } from './screen-vision.js';
import { attachWsBridge } from './ws-bridge.js';

// Strictly local-only binding (never 0.0.0.0)
export const HOST = '127.0.0.1';
export const DEFAULT_PORT = Number(process.env.PORT) || 8787;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes: number = 4 * 1024 * 1024,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf-8').trim();
  if (!text) return {};
  return JSON.parse(text) as Record<string, unknown>;
}

function getMemorySnapshot(memoryStore: MemoryStore): MemorySnapshot {
  return {
    profile: memoryStore.getProfile(),
    summaries: memoryStore.getRecentSummaries(20),
    pendingTurns: memoryStore.countRecentTurns(),
  };
}

function serveStatic(reqPath: string, res: http.ServerResponse): void {
  const safePath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(WEB_DIST_DIR, `.${safePath}`);

  if (!resolved.startsWith(WEB_DIST_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let targetFile = resolved;
  if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
    const ext = path.extname(safePath);
    if (ext && ext !== '.html') {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    targetFile = path.join(WEB_DIST_DIR, 'index.html');
  }

  if (!fs.existsSync(targetFile)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Frontend not built yet. Run "npm run build" first.');
    return;
  }

  const ext = path.extname(targetFile).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const isAsset = safePath.startsWith('/assets/');
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  fs.createReadStream(targetFile).pipe(res);
}

export function createAppServer(
  configStore: ConfigStore = new ConfigStore(),
  memoryStore: MemoryStore = new MemoryStore(PRIVATE_MEMORY_DB_PATH, PRIVATE_MEMORY_KEY_PATH),
): http.Server {
  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    const pathname = decodeURIComponent(url.pathname);

    try {
      // GET /health
      if (method === 'GET' && pathname === '/health') {
        const eff = configStore.getEffectiveConfig();
        sendJson(res, 200, {
          status: 'ok',
          configured: Boolean(eff.apiKey),
          voice: eff.voice,
        });
        return;
      }

      // GET /api/xai/config
      if (method === 'GET' && pathname === '/api/xai/config') {
        sendJson(res, 200, configStore.getPublicConfig(DEFAULT_XAI_VOICES));
        return;
      }

      // POST /api/xai/config
      if (method === 'POST' && pathname === '/api/xai/config') {
        const body = await readJsonBody(req, 64 * 1024);
        const hasApiKeyField = Object.prototype.hasOwnProperty.call(body, 'apiKey');
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : undefined;
        const voice = typeof body.voice === 'string' ? body.voice.trim() : undefined;
        const model = typeof body.model === 'string' ? body.model.trim() : undefined;
        const speed = typeof body.speed === 'number' ? body.speed : undefined;
        const screenIntervalSec =
          typeof body.screenIntervalSec === 'number' ? body.screenIntervalSec : undefined;

        if (hasApiKeyField && !apiKey) {
          sendJson(res, 400, { error: '请先输入有效的 xAI API Key。' });
          return;
        }

        if (apiKey) {
          try {
            const voices = await listXaiVoices(apiKey);
            configStore.setCachedVoices(voices);
          } catch (err) {
            const message =
              err instanceof Error && err.message
                ? err.message
                : 'xAI API Key 验证失败，请检查密钥是否正确及本机 VPN 是否连通。';
            sendJson(res, 400, { error: message });
            return;
          }
        }

        configStore.saveConfig({
          apiKey,
          voice,
          model,
          speed,
          screenIntervalSec,
        });

        sendJson(res, 200, {
          ok: true,
          ...configStore.getPublicConfig(DEFAULT_XAI_VOICES),
        });
        return;
      }

      // DELETE /api/xai/config
      if (method === 'DELETE' && pathname === '/api/xai/config') {
        configStore.clearApiKey();
        sendJson(res, 200, {
          ok: true,
          ...configStore.getPublicConfig(DEFAULT_XAI_VOICES),
        });
        return;
      }

      // GET /api/avatar
      if (method === 'GET' && pathname === '/api/avatar') {
        const avatar = configStore.findAvatarFile();
        if (!avatar) {
          res.writeHead(404, { 'Cache-Control': 'no-store' });
          res.end('Not Found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': avatar.contentType,
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(avatar.filePath).pipe(res);
        return;
      }

      // POST /api/avatar
      if (method === 'POST' && pathname === '/api/avatar') {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req, 8 * 1024 * 1024);
        } catch {
          sendJson(res, 400, { error: '图片体积过大或请求格式无效。' });
          return;
        }
        const imageDataUrl =
          typeof body.imageDataUrl === 'string' ? body.imageDataUrl : '';
        try {
          const saved = configStore.saveAvatarFromDataUrl(imageDataUrl);
          sendJson(res, 200, {
            ok: true,
            hasAvatar: saved.hasAvatar,
            avatarUrl: saved.avatarUrl,
          });
        } catch (err) {
          const message =
            err instanceof Error && err.message ? err.message : '头像图片格式无效。';
          sendJson(res, 400, { error: message });
        }
        return;
      }

      // DELETE /api/avatar
      if (method === 'DELETE' && pathname === '/api/avatar') {
        const deleted = configStore.deleteAvatar();
        sendJson(res, 200, {
          ok: true,
          hasAvatar: deleted.hasAvatar,
        });
        return;
      }

      // GET /api/persona
      if (method === 'GET' && pathname === '/api/persona') {
        sendJson(res, 200, configStore.getPersona());
        return;
      }

      // PUT /api/persona
      if (method === 'PUT' && pathname === '/api/persona') {
        const body = await readJsonBody(req, 128 * 1024);
        const content = typeof body.content === 'string' ? body.content : '';
        sendJson(res, 200, configStore.savePersona(content));
        return;
      }

      // POST /api/persona/reset
      if (method === 'POST' && pathname === '/api/persona/reset') {
        sendJson(res, 200, configStore.resetPersona());
        return;
      }

      // GET /api/memory
      if (method === 'GET' && pathname === '/api/memory') {
        sendJson(res, 200, getMemorySnapshot(memoryStore));
        return;
      }

      // DELETE /api/memory (reset all)
      if (method === 'DELETE' && pathname === '/api/memory') {
        memoryStore.resetAllMemory();
        sendJson(res, 200, getMemorySnapshot(memoryStore));
        return;
      }

      // POST /api/memory/profile
      if (method === 'POST' && pathname === '/api/memory/profile') {
        const body = await readJsonBody(req, 64 * 1024);
        const key = typeof body.key === 'string' ? body.key.trim() : '';
        const value = typeof body.value === 'string' ? body.value.trim() : '';
        if (!key || !value) {
          sendJson(res, 400, { error: '画像字段名和内容不能为空。' });
          return;
        }
        memoryStore.upsertProfile({ [key]: value });
        sendJson(res, 200, getMemorySnapshot(memoryStore));
        return;
      }

      // DELETE /api/memory/profile/:key
      const profileKeyMatch = /^\/api\/memory\/profile\/(.+)$/.exec(pathname);
      if (method === 'DELETE' && profileKeyMatch) {
        const key = profileKeyMatch[1].trim();
        if (key) {
          memoryStore.deleteProfileKey(key);
        }
        sendJson(res, 200, getMemorySnapshot(memoryStore));
        return;
      }

      // DELETE /api/memory/summaries/:id
      const summaryIdMatch = /^\/api\/memory\/summaries\/(\d+)$/.exec(pathname);
      if (method === 'DELETE' && summaryIdMatch) {
        const id = Number(summaryIdMatch[1]);
        if (Number.isFinite(id)) {
          memoryStore.deleteSummary(id);
        }
        sendJson(res, 200, getMemorySnapshot(memoryStore));
        return;
      }

      // POST /api/memory/compress
      if (method === 'POST' && pathname === '/api/memory/compress') {
        const apiKey = configStore.getEffectiveApiKey();
        if (!apiKey) {
          sendJson(res, 400, { error: '请先配置 xAI API Key 再执行记忆压缩。' });
          return;
        }
        const result = await compressRecentTurns(memoryStore, apiKey);
        sendJson(res, 200, {
          ok: true,
          result,
          memory: getMemorySnapshot(memoryStore),
        });
        return;
      }

      // POST /api/screen/frame
      if (method === 'POST' && pathname === '/api/screen/frame') {
        const apiKey = configStore.getEffectiveApiKey();
        if (!apiKey) {
          sendJson(res, 400, { error: '请先配置 xAI API Key 再使用屏幕陪伴。' });
          return;
        }
        const body = await readJsonBody(req, 4 * 1024 * 1024);
        const imageDataUrl =
          typeof body.imageDataUrl === 'string' ? body.imageDataUrl.trim() : '';
        const activeWindowTitle =
          typeof body.activeWindowTitle === 'string' ? body.activeWindowTitle.trim() : undefined;
        if (!imageDataUrl.startsWith('data:image/')) {
          sendJson(res, 400, { error: '缺少有效的屏幕画面数据。' });
          return;
        }
        const summary = await analyzeScreenFrame(
          imageDataUrl,
          apiKey,
          undefined,
          activeWindowTitle,
        );
        sendJson(res, 200, { summary });
        return;
      }

      // Static frontend serving
      if (method === 'GET' || method === 'HEAD') {
        serveStatic(pathname, res);
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Internal Server Error';
      console.error(`[liora-http] error method=${method} path=${pathname}: ${message}`);
      sendJson(res, 500, { error: '服务器内部错误' });
    }
  });

  attachWsBridge(server, configStore, memoryStore);
  return server;
}

export function startServer(port: number = DEFAULT_PORT): Promise<http.Server> {
  const server = createAppServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      console.log(`[liora] server listening at http://${HOST}:${port}`);
      resolve(server);
    });
  });
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  void startServer(DEFAULT_PORT);
}
