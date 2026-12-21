// Database migrations: existing data survives, versions are recorded, failures roll back.
import { existsSync, mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DatabaseTooNewError, MIGRATIONS, Store, type Migration } from '../../src/main/db';
import { tmp } from './helpers';

/** The exact schema Atelier 0.1.0 (main before this branch) created, without a version number. */
function legacyDb(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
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
    INSERT INTO projects VALUES ('p1', 'Proj', 'C:\\Users\\me\\proj', 1, 2);
    INSERT INTO conversations VALUES ('c1', 'Old chat', 'p1', 'sess-1', 1, 'opus', 1, 2);
    INSERT INTO messages VALUES ('m1', 'c1', 'user', '[{"type":"text","text":"hello"}]', NULL, 'u1', NULL, NULL, 1, 1);
    INSERT INTO kv VALUES ('settings', '{"theme":"dark","sendWithEnter":false}');
    INSERT INTO kv VALUES ('trust:C:\\Users\\me\\proj', 'abc');
  `);
  db.close();
}

const version = (file: string) => {
  const db = new DatabaseSync(file);
  const v = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  db.close();
  return v;
};

describe('Store migrations', () => {
  it('a fresh database is created at the newest version', () => {
    const file = path.join(tmp(), 'a.sqlite');
    const s = new Store(file);
    expect(s.migration).toEqual({ from: 0, to: MIGRATIONS.at(-1)!.version, backup: null });
    s.close();
    expect(version(file)).toBe(MIGRATIONS.at(-1)!.version);
  });

  it('an existing 0.1.0 database keeps all its data, gets a version and a backup', () => {
    const dir = tmp();
    const file = path.join(dir, 'atelier.sqlite');
    legacyDb(file);
    const s = new Store(file);
    expect(s.migration.from).toBe(0);
    expect(s.migration.backup).toBe(`${file}.backup-v0`);
    expect(existsSync(`${file}.backup-v0`)).toBe(true);
    expect(s.listProjects().map((p) => p.path)).toEqual(['C:\\Users\\me\\proj']);
    expect(s.getConversation('c1')).toMatchObject({ title: 'Old chat', sessionId: 'sess-1', starred: true, model: 'opus', projectId: 'p1' });
    expect(s.listMessages('c1')[0].blocks).toEqual([{ type: 'text', text: 'hello' }]);
    expect(s.getSettings()).toMatchObject({ theme: 'dark', sendWithEnter: false });
    expect(s.getKv('trust:C:\\Users\\me\\proj')).toBe('abc');
    s.close();
    // the backup is a full, readable copy of the old data
    const b = new DatabaseSync(`${file}.backup-v0`);
    expect((b.prepare('SELECT title FROM conversations').get() as { title: string }).title).toBe('Old chat');
    b.close();
  });

  it('opening again is a no-op (safe to rerun)', () => {
    const file = path.join(tmp(), 'a.sqlite');
    legacyDb(file);
    new Store(file).close();
    const s = new Store(file);
    expect(s.migration.from).toBe(s.migration.to);
    expect(s.migration.backup).toBeNull();
    expect(s.listConversations()).toHaveLength(1);
    s.close();
  });

  it('the baseline migration can run twice on the same database', () => {
    const db = new DatabaseSync(':memory:');
    MIGRATIONS[0].up(db);
    expect(() => MIGRATIONS[0].up(db)).not.toThrow();
    db.close();
  });

  it('a failing migration is rolled back and leaves the database at the last good version', () => {
    const file = path.join(tmp(), 'a.sqlite');
    legacyDb(file);
    new Store(file).close();
    const broken: Migration[] = [
      ...MIGRATIONS,
      {
        version: MIGRATIONS.at(-1)!.version + 1,
        name: 'half-done',
        up: (db) => {
          db.exec('ALTER TABLE conversations ADD COLUMN pinned INTEGER');
          db.exec('UPDATE conversations SET title = NULL'); // violates NOT NULL → throws
        },
      },
    ];
    expect(() => new Store(file, broken)).toThrow(/half-done\) failed and was rolled back/);
    expect(version(file)).toBe(MIGRATIONS.at(-1)!.version);
    const s = new Store(file);
    const cols = (s as unknown as { db: DatabaseSync }).db.prepare('PRAGMA table_info(conversations)').all() as { name: string }[];
    expect(cols.map((c) => c.name)).not.toContain('pinned');
    expect(s.getConversation('c1')?.title).toBe('Old chat');
    s.close();
  });

  it('a later migration applies on top and is recorded', () => {
    const file = path.join(tmp(), 'a.sqlite');
    legacyDb(file);
    new Store(file).close();
    const next: Migration[] = [...MIGRATIONS, { version: MIGRATIONS.at(-1)!.version + 1, name: 'add column', up: (db) => db.exec('ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0') }];
    const s = new Store(file, next);
    expect(s.migration).toMatchObject({ from: MIGRATIONS.at(-1)!.version, to: MIGRATIONS.at(-1)!.version + 1 });
    expect(s.migration.backup).toMatch(/backup-v1$/);
    expect(s.getConversation('c1')?.title).toBe('Old chat');
    s.close();
  });

  it('a database from a newer Atelier is refused untouched', () => {
    const file = path.join(tmp(), 'a.sqlite');
    legacyDb(file);
    const db = new DatabaseSync(file);
    db.exec('PRAGMA user_version = 99');
    db.close();
    expect(() => new Store(file)).toThrow(DatabaseTooNewError);
    expect(version(file)).toBe(99);
  });

  it('works with paths that contain spaces and non-ASCII characters (Windows profile names)', () => {
    const dir = path.join(tmp(), 'Jörg Müller', 'AppData', 'Roaming', 'Atelier');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'atelier.sqlite');
    legacyDb(file);
    const s = new Store(file);
    expect(existsSync(`${file}.backup-v0`)).toBe(true);
    expect(s.listConversations()).toHaveLength(1);
    s.close();
  });
});
