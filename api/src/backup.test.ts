// src/backup.test.ts
// End-to-end coverage of the backup machinery: real encrypted SQLCipher
// databases in a temp data dir, snapshot them, restore into a fresh dir, and
// prove the rows survive — including rows that only ever reached the WAL.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deriveKey, openDb } from './db-core';
import { backupDataDir, pruneBackups, restoreBackup } from './backup';

// setup.ts pins both of these before every test file; tests share its
// throwaway CRIBLIST_DATA_DIR rather than inventing a second convention.
const MASTER = process.env.CRIBLIST_MASTER_KEY as string;
const REGISTRY_INFO = 'criblist:registry';
// Must match db-core.ts / namespaces.ts; these are HKDF inputs, not labels.
const FAMILY_INFO = 'criblist:db';

let root: string;
let dataDir: string;
let destDir: string;

function keyedRegistry(): string {
  return deriveKey(MASTER, REGISTRY_INFO, REGISTRY_INFO);
}

function keyedFamily(familyId: string): string {
  return deriveKey(MASTER, familyId, FAMILY_INFO);
}

function buildFamilyDb(
  familyId: string,
  preCheckpoint: number,
  walOnly: number,
  prefix: string,
) {
  const dbPath = path.join(dataDir, 'db', `${familyId}.db`);
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = openDb(dbPath, keyedFamily(familyId));
  db.raw.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
  const ins = db.raw.prepare('INSERT INTO t (v) VALUES (?)');
  for (let i = 0; i < preCheckpoint; i++) ins.run(`${prefix}-main-${i}`);
  db.raw.pragma('wal_checkpoint(TRUNCATE)');
  for (let i = 0; i < walOnly; i++) ins.run(`${prefix}-wal-${i}`);
  return db;
}

function countRows(familyId: string, dir = dataDir): number {
  const db = openDb(path.join(dir, 'db', `${familyId}.db`), keyedFamily(familyId), {
    fileMustExist: true,
  });
  try {
    const row = db.raw.prepare('SELECT count(*) c FROM t').get() as { c: number };
    return row.c;
  } finally {
    db.close();
  }
}

describe('backupDataDir + restoreBackup', () => {
  beforeAll(() => {
    root = mkdtempSync(
      path.join(process.env.CRIBLIST_DATA_DIR ?? os.tmpdir(), 'criblist-backup-test-'),
    );
    dataDir = path.join(root, 'data');
    destDir = path.join(root, 'backups');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(destDir, { recursive: true });

    // A real registry: encrypted, WAL, a table + row.
    const reg = openDb(path.join(dataDir, 'registry.db'), keyedRegistry());
    reg.raw.exec('CREATE TABLE settings (id INTEGER PRIMARY KEY, v TEXT)');
    reg.raw.prepare('INSERT INTO settings (v) VALUES (?)').run('registry-row');
    reg.raw.pragma('wal_checkpoint(TRUNCATE)');
    reg.close();
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('captures WAL-only rows and a valid manifest in a tar.gz', async () => {
    // Open family DBs and keep them open: their recent rows live only in the
    // -wal file until the connection checkpoints or closes.
    const famA = buildFamilyDb('fam-aaaalphanumeric000001', 5, 5, 'a');
    const famB = buildFamilyDb('fam-bbbalphanumeric000001', 0, 3, 'b');

    const result = await backupDataDir({
      dataDir,
      destinationDir: destDir,
      masterKeyHex: MASTER,
      now: new Date('2026-01-02T03:04:05Z'),
    });

    expect(result.archivePath.endsWith('criblist-backup-2026-01-02T03-04-05-000Z.tar.gz')).toBe(true);
    // Gzip magic: 1f 8b.
    const head = readFileSync(result.archivePath).subarray(0, 2);
    expect([head[0], head[1]]).toEqual([0x1f, 0x8b]);

    // Registry plus every family DB, and nothing else.
    expect(result.manifest.entries.map((e) => e.path).sort()).toEqual(
      ['db/fam-aaaalphanumeric000001.db', 'db/fam-bbbalphanumeric000001.db', 'registry.db'].sort(),
    );
    expect(result.manifest.totals.databases).toBe(3);
    expect(result.manifest.totals.bytes).toBeGreaterThan(0);

    // No secret material in the manifest.
    const manifestText = JSON.stringify(result.manifest);
    expect(manifestText).not.toContain(MASTER);
    expect(manifestText).not.toContain(keyedRegistry());
    expect(manifestText).not.toContain(keyedFamily('fam-aaaalphanumeric000001'));

    // Each database entry has a hash, a user_version and table count.
    for (const e of result.manifest.entries) {
      expect(e.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(e.userVersion).toBeGreaterThanOrEqual(0);
      expect(e.tables).toBeGreaterThan(0);
    }

    // Restore, then prove rows survived, including the WAL-only ones.
    const restoreDir = path.join(root, 'restore-a');
    const restored = await restoreBackup({
      archivePath: result.archivePath,
      restoreDir,
      masterKeyHex: MASTER,
    });
    expect(restored.databases).toBe(3);

    // Installed at the data root, ready for the API to read after a restart.
    expect(existsSync(path.join(restoreDir, 'registry.db'))).toBe(true);
    expect(existsSync(path.join(restoreDir, 'db', 'fam-aaaalphanumeric000001.db'))).toBe(true);
    // The extraction scratch directory must not survive the restore.
    expect(
      readdirSync(restoreDir).filter((name) => name.startsWith('.restore-')),
    ).toEqual([]);

    expect(countRows('fam-aaaalphanumeric000001', restoreDir)).toBe(10); // 5 main + 5 wal-only
    expect(countRows('fam-bbbalphanumeric000001', restoreDir)).toBe(3); // all three were wal-only

    const reg = openDb(path.join(restoreDir, 'registry.db'), keyedRegistry(), {
      fileMustExist: true,
    });
    const row = reg.raw.prepare('SELECT v FROM settings').get() as { v: string };
    expect(row.v).toBe('registry-row');
    reg.close();

    famA.close();
    famB.close();
  }, 30_000);

  it('encrypts the archive and refuses a wrong passphrase or master key', async () => {
    const famC = buildFamilyDb('fam-cccalphanumeric000001', 2, 1, 'c');

    const plain = await backupDataDir({
      dataDir,
      destinationDir: destDir,
      masterKeyHex: MASTER,
      now: new Date('2026-02-03T04:05:06Z'),
    });

    const ciphered = await backupDataDir({
      dataDir,
      destinationDir: destDir,
      masterKeyHex: MASTER,
      passphrase: 'correct horse battery staple',
      now: new Date('2026-02-03T04:05:06Z'),
    });

    // The ciphered archive is not a gzip stream and does not start with gzip's magic.
    const cipheredHead = readFileSync(ciphered.archivePath).subarray(0, 2);
    expect([cipheredHead[0], cipheredHead[1]]).not.toEqual([0x1f, 0x8b]);
    expect(ciphered.archivePath).toMatch(/\.tar\.gz$/);
    expect(ciphered.manifest.encrypted).toBe(true);
    expect(plain.manifest.encrypted).toBe(false);

    // A restore with the wrong passphrase fails authentication, not silently.
    await expect(
      restoreBackup({
        archivePath: ciphered.archivePath,
        restoreDir: path.join(root, 'restore-wrong-pass'),
        masterKeyHex: MASTER,
        passphrase: 'incorrect horse',
      }),
    ).rejects.toThrow();

    // A different master key derives different subkeys, so the snapshot cannot
    // even be opened — the "backup without the key" failure mode.
    await expect(
      restoreBackup({
        archivePath: plain.archivePath,
        restoreDir: path.join(root, 'restore-wrong-key'),
        masterKeyHex: 'f'.repeat(64),
      }),
    ).rejects.toThrow();

    // And the same holds for reading a restored DB directly.
    const restoreDir = path.join(root, 'restore-c');
    await restoreBackup({
      archivePath: ciphered.archivePath,
      restoreDir,
      masterKeyHex: MASTER,
      passphrase: 'correct horse battery staple',
    });
    expect(countRows('fam-cccalphanumeric000001', restoreDir)).toBe(3);

    expect(() => {
      const wrong = openDb(
        path.join(restoreDir, 'db', 'fam-cccalphanumeric000001.db'),
        deriveKey('0'.repeat(64), 'fam-cccalphanumeric000001', FAMILY_INFO),
        { fileMustExist: true },
      );
      try {
        wrong.raw.prepare('SELECT count(*) FROM t').get();
      } finally {
        wrong.close();
      }
    }).toThrow();

    famC.close();
  }, 30_000);
});

describe('pruneBackups', () => {
  it('keeps only the N newest criblist-backup archives, ignoring other files', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'criblist-prune-test-'));
    const stamps = [
      '2026-01-01T00-00-00-000Z',
      '2026-01-02T00-00-00-000Z',
      '2026-01-03T00-00-00-000Z',
      '2026-01-04T00-00-00-000Z',
    ];
    for (const s of stamps) writeFileSync(path.join(dir, `criblist-backup-${s}.tar.gz`), 'x');
    writeFileSync(path.join(dir, 'unrelated.txt'), 'keep me');
    // Pruning orders by mtime; pin them so the test does not depend on how
    // quickly four writes happen to land.
    stamps.forEach((s, i) => {
      const when = new Date(Date.UTC(2026, 0, i + 1));
      utimesSync(path.join(dir, `criblist-backup-${s}.tar.gz`), when, when);
    });

    const removed = pruneBackups(dir, 2);

    expect(removed.sort()).toEqual([
      'criblist-backup-2026-01-01T00-00-00-000Z.tar.gz',
      'criblist-backup-2026-01-02T00-00-00-000Z.tar.gz',
    ]);
    expect(existsSync(path.join(dir, 'criblist-backup-2026-01-03T00-00-00-000Z.tar.gz'))).toBe(true);
    expect(existsSync(path.join(dir, 'criblist-backup-2026-01-04T00-00-00-000Z.tar.gz'))).toBe(true);
    expect(existsSync(path.join(dir, 'criblist-backup-2026-01-01T00-00-00-000Z.tar.gz'))).toBe(false);
    expect(existsSync(path.join(dir, 'unrelated.txt'))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('never deletes another app’s archives from a shared directory', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'criblist-prune-test-'));
    const ours = path.join(dir, 'criblist-backup-2026-01-02T00-00-00-000Z.tar.gz');
    // CRIBRACKER_* env fallbacks exist, but CribList was never called
    // CribTracker: its backups are a different product with different keys.
    const foreign = path.join(dir, 'cribtracker-backup-2026-01-01T00-00-00-000Z.tar.gz');
    writeFileSync(ours, 'x');
    writeFileSync(foreign, 'x');

    const removed = pruneBackups(dir, 0);

    expect(removed).toEqual(['criblist-backup-2026-01-02T00-00-00-000Z.tar.gz']);
    expect(existsSync(ours)).toBe(false);
    expect(existsSync(foreign)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('treats keep=0 as delete everything and never removes non-archives', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'criblist-prune-test-'));
    writeFileSync(path.join(dir, 'criblist-backup-2026-01-01T00-00-00-000Z.tar.gz'), 'x');
    writeFileSync(path.join(dir, 'keep.png'), 'x');
    const removed = pruneBackups(dir, 0);
    expect(removed).toEqual(['criblist-backup-2026-01-01T00-00-00-000Z.tar.gz']);
    expect(existsSync(path.join(dir, 'keep.png'))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});