import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { PersonaView, VoiceInfo, XaiConfigView } from '@liora/core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '../../..');
export const PRIVATE_DIR = process.env.LIORA_DATA_DIR?.trim()
  ? path.resolve(process.env.LIORA_DATA_DIR.trim())
  : path.join(REPO_ROOT, 'private');
export const CONFIG_FILE_PATH = path.join(PRIVATE_DIR, 'config.json');
export const PRIVATE_PERSONA_PATH = path.join(PRIVATE_DIR, 'persona.md');
export const EXAMPLE_PERSONA_PATH = process.env.LIORA_DEFAULT_PERSONA?.trim()
  ? path.resolve(process.env.LIORA_DEFAULT_PERSONA.trim())
  : path.join(REPO_ROOT, 'config', 'persona.example.md');
export const PRIVATE_MEMORY_DB_PATH = path.join(PRIVATE_DIR, 'liora_memory.db');
export const PRIVATE_MEMORY_KEY_PATH = path.join(PRIVATE_DIR, '.memory.key');
export const WEB_DIST_DIR = process.env.LIORA_WEB_DIST?.trim()
  ? path.resolve(process.env.LIORA_WEB_DIST.trim())
  : path.join(REPO_ROOT, 'packages', 'web', 'dist');

// Load .env if present (never override explicit process environment variables).
dotenv.config({ path: path.join(PRIVATE_DIR, '.env'), override: false });
if (!process.env.LIORA_DATA_DIR?.trim()) {
  dotenv.config({ path: path.join(REPO_ROOT, '.env'), override: false });
}

export interface StoredXaiConfig {
  apiKey?: string;
  voice?: string;
  model?: string;
  speed?: number;
  screenIntervalSec?: number;
}

export interface EffectiveXaiConfig {
  apiKey?: string;
  voice: string;
  model: string;
  speed: number;
  screenIntervalSec: number;
}

export function maskApiKey(rawKey: string | undefined): string | null {
  const key = (rawKey ?? '').trim();
  if (!key) {
    return null;
  }
  if (key.length <= 6) {
    return `••••${key.slice(-2)}`;
  }
  const dashIdx = key.indexOf('-');
  const prefix =
    dashIdx > 0 && dashIdx <= 6 ? key.slice(0, dashIdx + 1) : key.slice(0, 4);
  const suffix = key.slice(-4);
  return `${prefix}••••${suffix}`;
}

const AVATAR_MIME_TO_EXT: Record<string, { ext: string; mime: string }> = {
  png: { ext: 'png', mime: 'image/png' },
  jpeg: { ext: 'jpg', mime: 'image/jpeg' },
  jpg: { ext: 'jpg', mime: 'image/jpeg' },
  webp: { ext: 'webp', mime: 'image/webp' },
  gif: { ext: 'gif', mime: 'image/gif' },
};

const AVATAR_EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

export class ConfigStore {
  private data: StoredXaiConfig = {};
  private cachedVoices: VoiceInfo[] | null = null;
  private readonly storageDir: string;

  constructor(private readonly configPath: string = CONFIG_FILE_PATH) {
    this.storageDir = path.dirname(configPath);
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.configPath)) {
        this.data = {};
        return;
      }
      const raw = fs.readFileSync(this.configPath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;

      // Migrate gracefully if an older multi-provider config.json existed
      if (parsed && typeof parsed === 'object' && 'providers' in parsed) {
        const providers = parsed.providers as Record<string, StoredXaiConfig> | undefined;
        const xaiOld = providers?.xai;
        this.data = {
          apiKey: typeof xaiOld?.apiKey === 'string' ? xaiOld.apiKey : undefined,
          voice: typeof xaiOld?.voice === 'string' ? xaiOld.voice : undefined,
          model: typeof xaiOld?.model === 'string' ? xaiOld.model : undefined,
        };
        return;
      }

      this.data = {
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : undefined,
        voice: typeof parsed.voice === 'string' ? parsed.voice : undefined,
        model: typeof parsed.model === 'string' ? parsed.model : undefined,
        speed: typeof parsed.speed === 'number' ? parsed.speed : undefined,
        screenIntervalSec:
          typeof parsed.screenIntervalSec === 'number'
            ? parsed.screenIntervalSec
            : undefined,
      };
    } catch {
      this.data = {};
    }
  }

  private save(): void {
    const dir = path.dirname(this.configPath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(this.configPath, `${JSON.stringify(this.data, null, 2)}\n`, {
      encoding: 'utf-8',
      mode: 0o600,
    });
  }

  public getEffectiveApiKey(): string | undefined {
    const stored = (this.data.apiKey ?? '').trim();
    if (stored) return stored;
    const envKey = (process.env.XAI_API_KEY ?? '').trim();
    return envKey || undefined;
  }

  public getEffectiveConfig(): EffectiveXaiConfig {
    const apiKey = this.getEffectiveApiKey();
    const voice = (this.data.voice ?? '').trim() || 'liora';
    const model =
      (this.data.model ?? '').trim() ||
      (process.env.XAI_REALTIME_MODEL ?? '').trim() ||
      'grok-voice-latest';
    const speed =
      typeof this.data.speed === 'number' && Number.isFinite(this.data.speed) && this.data.speed > 0
        ? this.data.speed
        : 1.0;
    const screenIntervalSec =
      typeof this.data.screenIntervalSec === 'number' &&
      Number.isFinite(this.data.screenIntervalSec) &&
      this.data.screenIntervalSec >= 0
        ? Math.round(this.data.screenIntervalSec)
        : 1;

    return { apiKey, voice, model, speed, screenIntervalSec };
  }

  public setCachedVoices(voices: VoiceInfo[]): void {
    if (voices.length > 0) {
      this.cachedVoices = voices;
    }
  }

  public getCachedVoices(fallback: readonly VoiceInfo[]): VoiceInfo[] {
    return this.cachedVoices ?? [...fallback];
  }

  public getPublicConfig(fallbackVoices: readonly VoiceInfo[]): XaiConfigView {
    const eff = this.getEffectiveConfig();
    const avatar = this.getAvatarInfo();
    return {
      configured: Boolean(eff.apiKey),
      keyHint: maskApiKey(eff.apiKey),
      voice: eff.voice,
      model: eff.model,
      speed: eff.speed,
      screenIntervalSec: eff.screenIntervalSec,
      voices: this.getCachedVoices(fallbackVoices),
      hasAvatar: avatar.hasAvatar,
      avatarUrl: avatar.avatarUrl,
    };
  }

  public findAvatarFile(): { filePath: string; contentType: string; mtimeMs: number } | null {
    for (const [ext, contentType] of Object.entries(AVATAR_EXT_TO_MIME)) {
      const candidate = path.join(this.storageDir, `avatar${ext}`);
      try {
        if (fs.existsSync(candidate)) {
          const stat = fs.statSync(candidate);
          if (stat.isFile() && stat.size > 0) {
            return { filePath: candidate, contentType, mtimeMs: stat.mtimeMs };
          }
        }
      } catch {
        // Ignore stat error
      }
    }
    return null;
  }

  public getAvatarInfo(): { hasAvatar: boolean; avatarUrl: string | null } {
    const found = this.findAvatarFile();
    if (!found) {
      return { hasAvatar: false, avatarUrl: null };
    }
    return {
      hasAvatar: true,
      avatarUrl: `/api/avatar?t=${Math.floor(found.mtimeMs)}`,
    };
  }

  public deleteAvatar(): { hasAvatar: false } {
    for (const ext of Object.keys(AVATAR_EXT_TO_MIME)) {
      const candidate = path.join(this.storageDir, `avatar${ext}`);
      try {
        if (fs.existsSync(candidate)) {
          fs.unlinkSync(candidate);
        }
      } catch {
        // Ignore unlink error
      }
    }
    return { hasAvatar: false };
  }

  public saveAvatarFromDataUrl(imageDataUrl: string): { hasAvatar: true; avatarUrl: string } {
    const trimmed = imageDataUrl.trim();
    const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(
      trimmed,
    );
    if (!match) {
      throw new Error('仅支持 PNG、JPG、WebP 或 GIF 格式的图片。');
    }
    const formatKey = match[1].toLowerCase();
    const spec = AVATAR_MIME_TO_EXT[formatKey];
    if (!spec) {
      throw new Error('不支持的图片格式。');
    }
    const base64Payload = match[2].replace(/\s+/g, '');
    const buffer = Buffer.from(base64Payload, 'base64');
    if (buffer.byteLength === 0) {
      throw new Error('图片数据为空，请重新选择图片。');
    }
    if (buffer.byteLength > MAX_AVATAR_BYTES) {
      throw new Error('图片体积不能超过 5 MB，请压缩后再上传。');
    }

    fs.mkdirSync(this.storageDir, { recursive: true });
    this.deleteAvatar();
    const targetPath = path.join(this.storageDir, `avatar.${spec.ext}`);
    fs.writeFileSync(targetPath, buffer, { mode: 0o600 });
    return {
      hasAvatar: true,
      avatarUrl: `/api/avatar?t=${Date.now()}`,
    };
  }

  public saveConfig(patch: StoredXaiConfig): void {
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      this.data.apiKey = patch.apiKey.trim();
    }
    if (typeof patch.voice === 'string' && patch.voice.trim()) {
      this.data.voice = patch.voice.trim();
    }
    if (typeof patch.model === 'string' && patch.model.trim()) {
      this.data.model = patch.model.trim();
    }
    if (typeof patch.speed === 'number' && Number.isFinite(patch.speed) && patch.speed > 0) {
      this.data.speed = patch.speed;
    }
    if (
      typeof patch.screenIntervalSec === 'number' &&
      Number.isFinite(patch.screenIntervalSec) &&
      patch.screenIntervalSec >= 0
    ) {
      this.data.screenIntervalSec = Math.round(patch.screenIntervalSec);
    }
    this.save();
  }

  public clearApiKey(): void {
    delete this.data.apiKey;
    this.cachedVoices = null;
    this.save();
  }

  private readDefaultPersona(): string {
    try {
      if (fs.existsSync(EXAMPLE_PERSONA_PATH)) {
        const text = fs.readFileSync(EXAMPLE_PERSONA_PATH, 'utf-8').trim();
        if (text) return text;
      }
    } catch {
      // Fallback below
    }
    return 'You are Liora, a warm, attentive, and natural real-time voice companion.';
  }

  private getPersonaFilePath(): string {
    return path.join(this.storageDir, 'persona.md');
  }

  public getPersona(): PersonaView {
    const defaultContent = this.readDefaultPersona();
    const personaPath = this.getPersonaFilePath();
    try {
      if (fs.existsSync(personaPath)) {
        const custom = fs.readFileSync(personaPath, 'utf-8').trim();
        if (custom) {
          return {
            content: custom,
            isCustom: true,
            defaultContent,
          };
        }
      }
    } catch {
      // Fallback to default
    }
    return {
      content: defaultContent,
      isCustom: false,
      defaultContent,
    };
  }

  public savePersona(content: string): PersonaView {
    const trimmed = content.trim();
    if (!trimmed) {
      return this.resetPersona();
    }
    fs.mkdirSync(this.storageDir, { recursive: true });
    fs.writeFileSync(this.getPersonaFilePath(), `${trimmed}\n`, {
      encoding: 'utf-8',
      mode: 0o600,
    });
    return {
      content: trimmed,
      isCustom: true,
      defaultContent: this.readDefaultPersona(),
    };
  }

  public resetPersona(): PersonaView {
    const personaPath = this.getPersonaFilePath();
    try {
      if (fs.existsSync(personaPath)) {
        fs.unlinkSync(personaPath);
      }
    } catch {
      // Ignore unlink failure
    }
    const defaultContent = this.readDefaultPersona();
    return {
      content: defaultContent,
      isCustom: false,
      defaultContent,
    };
  }
}
