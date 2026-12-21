// Local persistence with Node's built-in SQLite (no native module to rebuild).
// Stores conversations, messages, projects and settings. Never credentials.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type {
  AppSettings,
  ChatMessage,
  Conversation,
  Project,
  SearchHit,
} from '../shared/types.js';

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  sendWithEnter: true,
  model: null,
  effort: 'default',
  permissionMode: 'default',
  policies: { fileEdits: 'ask', terminal: 'ask', network: 'ask', other: 'ask' },
  authMode: 'subscription',
  sidebarCollapsed: false,
};

type Row = Record<string, unknown>;

export interface Migration {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
}

/**
 * Schema migrations, applied in order, each in its own transaction together
 * with `PRAGMA user_version`. Never edit a shipped migration; add a new one.
 *
 * Version 1 is the schema every Atelier build up to and including 0.1.0 created
 * (with CREATE … IF NOT EXISTS and no version number), so it is safe to run on
 * those databases: it only creates what is missing.
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'baseline schema',
    up: (db) =>
      db.exec(`
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL, last_opened_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY, title TEXT NOT NULL,
          project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
          session_id TEXT, starred INTEGER NOT NULL DEFAULT 0, model TEXT,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          role TEXT NOT NULL, blocks TEXT NOT NULL, attachments TEXT,
          sdk_uuid TEXT, error TEXT, meta TEXT, created_at INTEGER NOT NULL,
          seq INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, seq);
        CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      `),
  },
];

export class DatabaseTooNewError extends Error {
  constructor(
    public found: number,
    public supported: number,
  ) {
    super(`This data was saved by a newer version of Atelier (schema ${found}; this version knows up to ${supported}). Please install the newer version again. Your data was not changed.`);
  }
}

/**
 * Brings the database to the newest schema. A database from a newer app
 * version is refused untouched. Before changing a database that already holds
 * data, a copy is written next to it (`<file>.backup-v<old>`). A failing
 * migration is rolled back, so the file stays at the last good version.
 */
export function migrate(db: DatabaseSync, file: string | null, migrations: Migration[] = MIGRATIONS): { from: number; to: number; backup: string | null } {
  const current = Number((db.prepare('PRAGMA user_version').get() as Row).user_version ?? 0);
  const latest = migrations.reduce((m, x) => Math.max(m, x.version), 0);
  if (current > latest) throw new DatabaseTooNewError(current, latest);
  const pending = migrations.filter((m) => m.version > current).sort((a, b) => a.version - b.version);
  if (!pending.length) return { from: current, to: current, backup: null };
  let backup: string | null = null;
  const hasData = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get();
  if (file && file !== ':memory:' && hasData) {
    backup = `${file}.backup-v${current}`;
    if (!existsSync(backup)) db.prepare('VACUUM INTO ?').run(backup);
  }
  for (const m of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      m.up(db);
      db.exec(`PRAGMA user_version = ${Math.trunc(m.version)}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`Database update ${m.version} (${m.name}) failed and was rolled back: ${(e as Error).message}`, { cause: e });
    }
  }
  return { from: current, to: latest, backup };
}

export class Store {
  private db: DatabaseSync;
  readonly migration: { from: number; to: number; backup: string | null };

  constructor(file: string, migrations: Migration[] = MIGRATIONS) {
    this.db = new DatabaseSync(file);
    try {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      this.migration = migrate(this.db, file, migrations);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  close() {
    this.db.close();
  }

  // ---------- settings ----------
  getSettings(): AppSettings {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get('settings') as Row | undefined;
    if (!row) return structuredClone(DEFAULT_SETTINGS);
    try {
      const parsed = JSON.parse(String(row.value));
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        policies: { ...DEFAULT_SETTINGS.policies, ...(parsed.policies ?? {}) },
      };
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }

  saveSettings(s: AppSettings) {
    this.setKv('settings', JSON.stringify(s));
  }

  getKv(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as Row | undefined;
    return row ? String(row.value) : null;
  }

  setKv(key: string, value: string) {
    this.db
      .prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  deleteKv(key: string) {
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
  }

  // ---------- projects ----------
  listProjects(): Project[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY last_opened_at DESC').all() as Row[]).map(toProject);
  }

  getProject(id: string): Project | null {
    const r = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    return r ? toProject(r) : null;
  }

  upsertProject(path: string, name: string): Project {
    const existing = this.db.prepare('SELECT * FROM projects WHERE path = ?').get(path) as Row | undefined;
    const now = Date.now();
    if (existing) {
      this.db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run(now, String(existing.id));
      return { ...toProject(existing), lastOpenedAt: now };
    }
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO projects(id, name, path, created_at, last_opened_at) VALUES(?, ?, ?, ?, ?)')
      .run(id, name, path, now, now);
    return { id, name, path, createdAt: now, lastOpenedAt: now };
  }

  touchProject(id: string) {
    this.db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run(Date.now(), id);
  }

  renameProject(id: string, name: string) {
    this.db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(name, id);
  }

  removeProject(id: string) {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  // ---------- conversations ----------
  listConversations(): Conversation[] {
    return (this.db.prepare('SELECT * FROM conversations ORDER BY updated_at DESC').all() as Row[]).map(toConversation);
  }

  getConversation(id: string): Conversation | null {
    const r = this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Row | undefined;
    return r ? toConversation(r) : null;
  }

  createConversation(projectId: string | null): Conversation {
    const now = Date.now();
    const c: Conversation = {
      id: randomUUID(),
      title: 'New chat',
      projectId,
      sessionId: null,
      starred: false,
      model: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .prepare(
        'INSERT INTO conversations(id, title, project_id, session_id, starred, model, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(c.id, c.title, projectId, null, 0, null, now, now);
    return c;
  }

  updateConversation(id: string, patch: Partial<Pick<Conversation, 'title' | 'sessionId' | 'starred' | 'model' | 'projectId'>>) {
    const cur = this.getConversation(id);
    if (!cur) throw new Error('Conversation not found');
    const next = { ...cur, ...patch, updatedAt: Date.now() };
    this.db
      .prepare('UPDATE conversations SET title = ?, project_id = ?, session_id = ?, starred = ?, model = ?, updated_at = ? WHERE id = ?')
      .run(next.title, next.projectId, next.sessionId, next.starred ? 1 : 0, next.model, next.updatedAt, id);
    return next;
  }

  deleteConversation(id: string) {
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    this.deleteKv(`chatGrants:${id}`);
  }

  searchConversations(query: string): SearchHit[] {
    const q = `%${query.replace(/[%_]/g, (m) => '\\' + m)}%`;
    const rows = this.db
      .prepare(
        `SELECT c.id AS id, c.title AS title, m.blocks AS blocks
         FROM conversations c LEFT JOIN messages m ON m.conversation_id = c.id
         WHERE c.title LIKE ? ESCAPE '\\' OR m.blocks LIKE ? ESCAPE '\\'
         ORDER BY c.updated_at DESC LIMIT 200`,
      )
      .all(q, q) as Row[];
    const seen = new Map<string, SearchHit>();
    const needle = query.toLowerCase();
    for (const r of rows) {
      const id = String(r.id);
      if (seen.has(id)) continue;
      let snippet = '';
      if (r.blocks) {
        const text = extractText(String(r.blocks));
        const i = text.toLowerCase().indexOf(needle);
        if (i >= 0) snippet = (i > 30 ? '…' : '') + text.slice(Math.max(0, i - 30), i + 90).replace(/\s+/g, ' ');
      }
      seen.set(id, { conversationId: id, title: String(r.title), snippet });
      if (seen.size >= 30) break;
    }
    return [...seen.values()];
  }

  // ---------- messages ----------
  listMessages(conversationId: string): ChatMessage[] {
    return (
      this.db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq ASC').all(conversationId) as Row[]
    ).map(toMessage);
  }

  getMessage(id: string): (ChatMessage & { seq: number }) | null {
    const r = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    return r ? { ...toMessage(r), seq: Number(r.seq) } : null;
  }

  saveMessage(m: ChatMessage) {
    const existing = this.db.prepare('SELECT seq FROM messages WHERE id = ?').get(m.id) as Row | undefined;
    const args = [
      JSON.stringify(m.blocks),
      m.attachments ? JSON.stringify(m.attachments) : null,
      m.sdkUuid ?? null,
      m.error ?? null,
      m.meta ? JSON.stringify(m.meta) : null,
    ] as const;
    if (existing) {
      this.db
        .prepare('UPDATE messages SET blocks = ?, attachments = ?, sdk_uuid = ?, error = ?, meta = ? WHERE id = ?')
        .run(...args, m.id);
    } else {
      const max = this.db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM messages WHERE conversation_id = ?')
        .get(m.conversationId) as Row;
      this.db
        .prepare(
          'INSERT INTO messages(blocks, attachments, sdk_uuid, error, meta, id, conversation_id, role, created_at, seq) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(...args, m.id, m.conversationId, m.role, m.createdAt, Number(max.s) + 1);
    }
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(Date.now(), m.conversationId);
  }

  /** Delete the given message and every later message of its conversation. */
  truncateFrom(messageId: string) {
    const m = this.getMessage(messageId);
    if (!m) return;
    this.db.prepare('DELETE FROM messages WHERE conversation_id = ? AND seq >= ?').run(m.conversationId, m.seq);
  }
}

function extractText(blocksJson: string): string {
  try {
    const blocks = JSON.parse(blocksJson) as Array<{ type: string; text?: string }>;
    return blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('\n');
  } catch {
    return '';
  }
}

function toProject(r: Row): Project {
  return {
    id: String(r.id),
    name: String(r.name),
    path: String(r.path),
    createdAt: Number(r.created_at),
    lastOpenedAt: Number(r.last_opened_at),
  };
}

function toConversation(r: Row): Conversation {
  return {
    id: String(r.id),
    title: String(r.title),
    projectId: r.project_id == null ? null : String(r.project_id),
    sessionId: r.session_id == null ? null : String(r.session_id),
    starred: Number(r.starred) === 1,
    model: r.model == null ? null : String(r.model),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function toMessage(r: Row): ChatMessage {
  return {
    id: String(r.id),
    conversationId: String(r.conversation_id),
    role: String(r.role) as ChatMessage['role'],
    blocks: JSON.parse(String(r.blocks)),
    attachments: r.attachments ? JSON.parse(String(r.attachments)) : undefined,
    sdkUuid: r.sdk_uuid == null ? null : String(r.sdk_uuid),
    error: r.error == null ? null : String(r.error),
    meta: r.meta ? JSON.parse(String(r.meta)) : null,
    createdAt: Number(r.created_at),
  };
}
