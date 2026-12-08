// db-core.ts
// Shared SQLite plumbing for Criblist's per-family namespace strategy.
//
//   - better-sqlite3-multiple-ciphers provides the driver.
//   - Each family gets its own SQLCipher-encrypted SQLite file.
//   - SqliteFacade mirrors the libsql execute() shape so route code has one
//     consistent statement API.
//
// This module is a dependency leaf: migrations.ts + namespaces.ts (registry +
// family clients) import from here.
import Database from 'better-sqlite3-multiple-ciphers';
import { hkdfSync } from 'node:crypto';
import dotenv from 'dotenv';
import { log } from './logger';

dotenv.config();

// The household row that scopes every record inside a family namespace DB.
// A namespace DB is one family, so every record hard-pins to this singleton.
export const NAMESPACE_HOUSEHOLD_ID = 1;

// Opaque, server-generated family identifier carried in the JWT, used as the
// DB filename and path parameter. Never derived from user input.
export const FAMILY_ID_RE = /^[A-Za-z0-9-]{10,64}$/;

// HKDF accepts an IKM of any length, so a short key would boot happily and
// silently derive every family subkey from a low-entropy secret. Enforce it.
const MASTER_KEY_HEX_LENGTH = 64;
const HEX_RE = /^[0-9a-fA-F]+$/;

// ---------------------------------------------------------------------------
// Master key + HKDF key derivation
// ---------------------------------------------------------------------------
let cachedMasterKey: string | null = null;

export function getMasterKeyHex(): string {
  if (cachedMasterKey) return cachedMasterKey;
  const env =
    process.env.CRIBLIST_MASTER_KEY?.trim() ||
    process.env.CRIBTRACKER_MASTER_KEY?.trim() ||
    process.env.NIDO_MASTER_KEY?.trim();
  if (!env) {
    throw new Error(
      'CRIBLIST_MASTER_KEY is not set. It is required: there is no default. ' +
        'Generate one with `openssl rand -hex 32` and supply it via the environment. ' +
        'Every family database is encrypted with a key derived from it, so it must ' +
        'be stored and backed up alongside the data.',
    );
  }
  if (!HEX_RE.test(env)) {
    throw new Error(
      `CRIBLIST_MASTER_KEY must be a hex string (generate with: openssl rand -hex 32). ` +
        `Got ${env.length} characters of non-hex input.`,
    );
  }
  if (env.length !== MASTER_KEY_HEX_LENGTH) {
    throw new Error(
      `CRIBLIST_MASTER_KEY must be exactly ${MASTER_KEY_HEX_LENGTH} hex characters ` +
        `(32 bytes; generate with: openssl rand -hex 32). Got ${env.length}.`,
    );
  }
  cachedMasterKey = env.toLowerCase();
  return cachedMasterKey;
}

export function getDataDir(): string {
  // Point this at a persisted volume in production; the default './data' is
  // container-local and is lost on recreate.
  return (
    process.env.CRIBLIST_DATA_DIR ||
    process.env.CRIBTRACKER_DATA_DIR ||
    process.env.NIDO_DATA_DIR ||
    './data'
  );
}

// HKDF-SHA256 -> 32-byte SQLCipher raw key (64 lowercase hex). Distinct
// namespaces/uses derive distinct keys from the single master key via the
// info parameter, so one exposed subkey never compromises the others.
//
// 'criblist:db' is a key-derivation input. Changing it re-derives every family
// subkey and makes existing databases unreadable.
export function deriveKey(masterKeyHex: string, salt: string, info = 'criblist:db'): string {
  const okm = hkdfSync('sha256', Buffer.from(masterKeyHex, 'hex'), salt, info, 32);
  // Node 25 returns an ArrayBuffer — wrap so .toString('hex') yields the key.
  return Buffer.from(okm).toString('hex');
}

export function assertFamilyId(familyId: string): void {
  if (!FAMILY_ID_RE.test(familyId)) {
    throw new Error(`Invalid familyId "${familyId}" — expected ${FAMILY_ID_RE}`);
  }
}

// ---------------------------------------------------------------------------
// Libsql-compatible facade over better-sqlite3
// ---------------------------------------------------------------------------
export type SqlRequest = { sql: string; args?: unknown[] };

export interface ResultSet {
  rows: Record<string, unknown>[];
  columns: string[];
  rowsAffected: number;
  lastInsertRowid: number;
  duration: number;
}

export type RawDatabase = InstanceType<typeof Database>;

export interface OpenDbOptions {
  fileMustExist?: boolean;
  /** Enable WAL journal mode. Defaults to true for encrypted namespaces. */
  wal?: boolean;
}

export class SqliteFacade {
  readonly raw: RawDatabase;

  constructor(raw: RawDatabase) {
    this.raw = raw;
  }

  async execute(request: string | SqlRequest): Promise<ResultSet> {
    const { sql, args } = typeof request === 'string' ? { sql: request, args: [] } : request;
    const params = args ?? [];
    const trimmed = sql.trimStart();

    // PRAGMA cannot be prepared normally in every fork build — route it
    // through the driver's pragma() helper, which returns row objects.
    if (/^PRAGMA\b/i.test(trimmed)) {
      const rows = this.raw.pragma(trimmed.replace(/^PRAGMA\s+/i, '')) as Record<
        string,
        unknown
      >[];
      return {
        rows,
        columns: rows.length ? Object.keys(rows[0] ?? {}) : [],
        rowsAffected: 0,
        lastInsertRowid: 0,
        duration: 0,
      };
    }

    const stmt = this.raw.prepare(sql);

    // Read-shaped statements return rows; everything else is a mutation that
    // reports changes + lastInsertRowid (the shape routes rely on).
    if (/^(SELECT|WITH|EXPLAIN)\b/i.test(trimmed) || /\bRETURNING\b/i.test(sql)) {
      const rows = params.length ? stmt.all(...params) : stmt.all();
      return {
        rows: rows as Record<string, unknown>[],
        columns: stmt.columns().map((c) => c.name),
        rowsAffected: 0,
        lastInsertRowid: 0,
        duration: 0,
      };
    }

    const info = params.length ? stmt.run(...params) : stmt.run();
    return {
      rows: [],
      columns: [],
      rowsAffected: info.changes,
      lastInsertRowid: Number(info.lastInsertRowid),
      duration: 0,
    };
  }

  // Mirrors libsql's async transaction(fn).
  async transaction<T>(fn: (tx: SqliteFacade) => Promise<T>): Promise<T> {
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      const result = await fn(this);
      this.raw.exec('COMMIT');
      return result;
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.raw.close();
  }
}

/**
 * Open a SQLite file. When hexKey is provided the file is opened as an
 * SQLCipher database using the raw 64-hex key (cipher=sqlcipher, legacy=4).
 */
export function openDb(
  dbPath: string,
  hexKey?: string | null,
  options: OpenDbOptions = {},
): SqliteFacade {
  const raw =
    options.fileMustExist === true
      ? new Database(dbPath, { fileMustExist: true })
      : new Database(dbPath);
  if (hexKey) {
    raw.pragma("cipher = 'sqlcipher'");
    raw.pragma('legacy = 4');
    raw.pragma(`key = "x'${hexKey}'"`);
  }
  if (options.wal ?? Boolean(hexKey)) {
    raw.pragma('journal_mode = WAL');
  }
  raw.pragma('busy_timeout = 5000');
  raw.pragma('foreign_keys = ON');
  log.debug('database opened', { event: 'db_open', dbPath, encrypted: Boolean(hexKey) });
  return new SqliteFacade(raw);
}

// ---------------------------------------------------------------------------
// Versioned migrations, gated by PRAGMA user_version
// ---------------------------------------------------------------------------
export interface Migration {
  version: number;
  name: string;
  sql?: string;
  /**
   * A guarded migration, for DDL SQLite cannot express conditionally — an
   * `ADD COLUMN` that must be a no-op when the column is already present.
   * Used instead of `sql` when set.
   */
  run?: (raw: RawDatabase) => void;
}

/**
 * Apply migrations whose version is above the DB's current user_version.
 * Each migration runs in its own transaction; failure rolls back and throws.
 * Sync, because better-sqlite3 is sync — safe to call from async contexts.
 */
export function runMigrations(raw: RawDatabase, migrations: readonly Migration[]): void {
  const row = raw.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
  const from = row?.user_version ?? 0;
  let current = from;
  let applied = 0;
  for (const m of migrations) {
    if (m.version <= current) continue;
    raw.exec('BEGIN');
    try {
      if (m.run) m.run(raw);
      else if (m.sql) raw.exec(m.sql);
      else throw new Error(`migration ${m.version} (${m.name}) has neither sql nor run`);
      raw.pragma(`user_version = ${m.version}`);
      raw.exec('COMMIT');
    } catch (error) {
      raw.exec('ROLLBACK');
      log.error('migration failed and was rolled back', {
        event: 'db_migration_failed',
        version: m.version,
        name: m.name,
        from,
        err: error,
      });
      throw error;
    }
    current = m.version;
    applied += 1;
  }
  if (applied > 0) {
    log.info('schema migrations applied', {
      event: 'db_migrate',
      from,
      to: current,
      applied,
    });
  }
}
