import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface RecentTurn {
  id: number;
  sessionId: string;
  role: string;
  content: string;
  createdAt: string;
}

export interface MemorySummaryItem {
  id: number;
  text: string;
  createdAt: string;
}

export interface MemoryContextResult {
  profileText: string;
  summariesText: string;
  combinedText: string;
}

const CANONICAL_PROFILE_ORDER = ['称呼', '喜好', '禁忌', '重要日期', '近况'];
const KEY_BYTES = 32;
const IV_BYTES = 12;

function utcNowIso(): string {
  return new Date().toISOString();
}

function truncateText(text: string, limit: number): string {
  if (limit <= 0) return '';
  if (text.length <= limit) return text;
  if (limit === 1) return text.slice(0, 1);
  return `${text.slice(0, limit - 1).trimEnd()}…`;
}

export class MemoryStore {
  readonly dbPath: string;
  readonly keyPath: string;
  private readonly key: Buffer;
  private readonly db: DatabaseSync;

  constructor(
    dbPath: string = path.resolve(process.cwd(), 'private', 'liora_memory.db'),
    keyPath?: string,
  ) {
    this.dbPath = path.resolve(dbPath);
    this.keyPath = keyPath
      ? path.resolve(keyPath)
      : path.join(path.dirname(this.dbPath), '.memory.key');

    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    fs.mkdirSync(path.dirname(this.keyPath), { recursive: true });

    this.key = this.loadOrCreateKey();
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private loadOrCreateKey(): Buffer {
    const envKey = (process.env.LIORA_MEMORY_KEY || '').trim();
    if (envKey) {
      return crypto.createHash('sha256').update(envKey, 'utf8').digest();
    }

    if (fs.existsSync(this.keyPath)) {
      const raw = fs.readFileSync(this.keyPath);
      if (raw.byteLength === KEY_BYTES) {
        return raw;
      }
      const asText = raw.toString('utf8').trim();
      if (asText) {
        const decoded = Buffer.from(asText, 'base64');
        if (decoded.byteLength === KEY_BYTES) {
          return decoded;
        }
        return crypto.createHash('sha256').update(asText, 'utf8').digest();
      }
    }

    const generated = crypto.randomBytes(KEY_BYTES);
    fs.writeFileSync(this.keyPath, generated, { mode: 0o600 });
    return generated;
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS profile (
        key TEXT PRIMARY KEY,
        value_enc TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS summaries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        summary_enc TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS recent (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content_enc TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_recent_session
      ON recent (session_id, id);
    `);
  }

  private encrypt(plaintext: string): string {
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  private decrypt(token: string): string {
    const parts = token.split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') {
      throw new Error('Invalid encrypted memory payload');
    }
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
  }

  addRecentTurn(sessionId: string, role: string, text: string): number {
    const cleaned = text.trim();
    if (!cleaned) return 0;
    const stmt = this.db.prepare(
      'INSERT INTO recent (session_id, role, content_enc, created_at) VALUES (?, ?, ?, ?)',
    );
    const res = stmt.run(sessionId, role, this.encrypt(cleaned), utcNowIso());
    return Number(res.lastInsertRowid);
  }

  getRecentTurns(sessionId?: string): RecentTurn[] {
    const rows = (
      sessionId
        ? this.db
            .prepare(
              'SELECT id, session_id, role, content_enc, created_at FROM recent WHERE session_id = ? ORDER BY id ASC',
            )
            .all(sessionId)
        : this.db
            .prepare(
              'SELECT id, session_id, role, content_enc, created_at FROM recent ORDER BY id ASC',
            )
            .all()
    ) as Array<{
      id: number;
      session_id: string;
      role: string;
      content_enc: string;
      created_at: string;
    }>;

    return rows.map((row) => ({
      id: Number(row.id),
      sessionId: row.session_id,
      role: row.role,
      content: this.decrypt(row.content_enc),
      createdAt: row.created_at,
    }));
  }

  clearRecentTurns(sessionId?: string): number {
    const res = sessionId
      ? this.db.prepare('DELETE FROM recent WHERE session_id = ?').run(sessionId)
      : this.db.prepare('DELETE FROM recent').run();
    return Number(res.changes);
  }

  countRecentTurns(sessionId?: string): number {
    const row = (
      sessionId
        ? this.db
            .prepare('SELECT COUNT(*) AS cnt FROM recent WHERE session_id = ?')
            .get(sessionId)
        : this.db.prepare('SELECT COUNT(*) AS cnt FROM recent').get()
    ) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  getProfile(): Record<string, string> {
    const rows = this.db
      .prepare('SELECT key, value_enc FROM profile ORDER BY key ASC')
      .all() as Array<{ key: string; value_enc: string }>;

    const profile: Record<string, string> = {};
    for (const row of rows) {
      profile[row.key] = this.decrypt(row.value_enc);
    }
    return profile;
  }

  upsertProfile(updates: Record<string, string>): void {
    const stmt = this.db.prepare(`
      INSERT INTO profile (key, value_enc, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value_enc = excluded.value_enc,
        updated_at = excluded.updated_at
    `);
    const now = utcNowIso();
    for (const [rawKey, rawVal] of Object.entries(updates)) {
      const key = rawKey.trim();
      const val = typeof rawVal === 'string' ? rawVal.trim() : '';
      if (!key || !val) continue;
      stmt.run(key, this.encrypt(val), now);
    }
  }

  deleteProfileKey(key: string): boolean {
    const trimmed = key.trim();
    if (!trimmed) return false;
    const res = this.db.prepare('DELETE FROM profile WHERE key = ?').run(trimmed);
    return Number(res.changes) > 0;
  }

  addSummary(text: string): number {
    const cleaned = text.trim();
    if (!cleaned) return 0;
    const stmt = this.db.prepare(
      'INSERT INTO summaries (summary_enc, created_at) VALUES (?, ?)',
    );
    const res = stmt.run(this.encrypt(cleaned), utcNowIso());
    return Number(res.lastInsertRowid);
  }

  getRecentSummaries(limit = 10): MemorySummaryItem[] {
    if (limit <= 0) return [];
    const rows = this.db
      .prepare(
        'SELECT id, summary_enc, created_at FROM summaries ORDER BY id DESC LIMIT ?',
      )
      .all(limit) as Array<{
      id: number;
      summary_enc: string;
      created_at: string;
    }>;

    return rows.reverse().map((row) => ({
      id: Number(row.id),
      text: this.decrypt(row.summary_enc),
      createdAt: row.created_at,
    }));
  }

  deleteSummary(id: number): boolean {
    const res = this.db.prepare('DELETE FROM summaries WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  resetAllMemory(): void {
    this.db.exec('DELETE FROM profile; DELETE FROM summaries; DELETE FROM recent;');
  }

  buildMemoryContext(maxChars = 2000): MemoryContextResult {
    if (maxChars <= 0) {
      return { profileText: '', summariesText: '', combinedText: '' };
    }

    const profile = this.getProfile();
    const summaries = this.getRecentSummaries(5);

    const profileKeys = [
      ...CANONICAL_PROFILE_ORDER.filter((k) => k in profile),
      ...Object.keys(profile)
        .filter((k) => !CANONICAL_PROFILE_ORDER.includes(k))
        .sort(),
    ];

    let profileText =
      profileKeys.length > 0
        ? ['【用户画像】', ...profileKeys.map((k) => `- ${k}：${profile[k]}`)].join(
            '\n',
          )
        : '（暂无已记录的用户画像）';

    let summariesText =
      summaries.length > 0
        ? [
            '【最近对话摘要】',
            ...summaries.map((item, idx) => `${idx + 1}. ${item.text}`),
          ].join('\n')
        : '（暂无历史对话摘要）';

    const sep = '\n\n';
    const rawCombined = `${profileText}${sep}${summariesText}`;
    if (rawCombined.length <= maxChars) {
      return { profileText, summariesText, combinedText: rawCombined };
    }

    const usable = Math.max(0, maxChars - sep.length);
    const profileBudget = Math.min(
      profileText.length,
      Math.max(Math.floor(usable / 2), usable - summariesText.length),
    );
    profileText = truncateText(profileText, profileBudget);

    const remaining = Math.max(0, usable - profileText.length);
    summariesText = truncateText(summariesText, remaining);

    const combinedText =
      profileText && summariesText
        ? `${profileText}${sep}${summariesText}`
        : truncateText(profileText || summariesText, maxChars);

    return {
      profileText,
      summariesText,
      combinedText: combinedText.slice(0, maxChars),
    };
  }

  close(): void {
    this.db.close();
  }
}
