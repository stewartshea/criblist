// backup.ts
// Consistent, encryption-preserving backup of a CribList data directory.
//
// Why this is not `tar` over the data dir: the databases are WAL-mode
// SQLCipher files. Recent commits live in the `-wal` sidecar until a
// checkpoint, so a file-level copy can capture a torn database or silently
// drop the newest writes. Each database is instead snapshotted through
// `VACUUM INTO`, which reads a transactionally consistent view (WAL included)
// and writes a standalone file with the same cipher applied.
//
// CribList has no blob store: the entire data directory is `registry.db` at
// the root plus one encrypted `db/<familyId>.db` per family namespace.
import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { type RawDatabase, deriveKey, getDataDir, getMasterKeyHex, openDb } from './db-core';
import { log } from './logger';
import { sha256File, writeTarGz, type TarEntry } from './tar';

const REGISTRY_FILE = 'registry.db';
const FAMILY_DIR = 'db';
// HKDF inputs. These MUST match namespaces.ts exactly: they are key material,
// not branding, and drifting one character makes an existing database
// undecryptable.
const REGISTRY_INFO = 'criblist:registry';
const FAMILY_INFO = 'criblist:db';
const CIPHER_MAGIC = Buffer.from('CRIBLST1');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface BackupOptions {
  /** Where the archive is written. Created if absent. */
  destinationDir: string;
  dataDir?: string;
  masterKeyHex?: string;
  /** Encrypts the finished archive, on top of the per-database encryption. */
  passphrase?: string;
  now?: Date;
}

export interface ManifestEntry {
  path: string;
  kind: 'database';
  bytes: number;
  sha256: string;
  familyId?: string;
  userVersion?: number;
  tables?: number;
}

export interface BackupManifest {
  manifestVersion: 1;
  createdAt: string;
  encrypted: boolean;
  totals: { databases: number; bytes: number };
  entries: ManifestEntry[];
}

export interface BackupResult {
  archivePath: string;
  manifest: BackupManifest;
}

/**
 * Open a database with the raw key. `openDb` is the same helper the runtime
 * uses, so the cipher sequence cannot drift from namespaces.ts; WAL is off
 * here because snapshots only read.
 */
function openKeyed(dbPath: string, hexKey: string) {
  return openDb(dbPath, hexKey, { fileMustExist: true, wal: false });
}

function countTables(raw: RawDatabase): number {
  const row = raw
    .prepare("SELECT count(*) AS c FROM sqlite_master WHERE type = 'table'")
    .get() as { c: number } | undefined;
  return row?.c ?? 0;
}

function readUserVersion(raw: RawDatabase): number {
  const row = raw.pragma('user_version') as { user_version?: number }[] | undefined;
  return row?.[0]?.user_version ?? 0;
}

/**
 * Prove a snapshot database is sound by reopening it with the same key and
 * running integrity_check. A backup nobody has ever restored is a rumour, and
 * this is the only moment corruption is cheap to discover.
 */
export function verifySnapshot(
  destPath: string,
  hexKey: string,
  relativePath: string,
): { userVersion: number; tables: number } {
  const check = openKeyed(destPath, hexKey);
  try {
    const integrityRow = check.raw.pragma('integrity_check') as
      | { integrity_check?: string }[]
      | undefined;
    if (integrityRow?.[0]?.integrity_check !== 'ok') {
      throw new Error(
        `integrity_check failed for ${relativePath}: ${String(integrityRow?.[0]?.integrity_check)}`,
      );
    }
    return { userVersion: readUserVersion(check.raw), tables: countTables(check.raw) };
  } finally {
    check.close();
  }
}

/**
 * Snapshot one database and prove the copy is sound.
 */
async function snapshotDatabase(
  sourcePath: string,
  destPath: string,
  hexKey: string,
  relativePath: string,
  familyId: string | undefined,
): Promise<ManifestEntry> {
  const source = openKeyed(sourcePath, hexKey);
  try {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    // VACUUM INTO refuses to overwrite, which is what we want for a fresh
    // staging path. It is the only snapshot route that works here: this
    // SQLCipher fork rejects the online backup() API as "incompatible source
    // and target databases".
    source.raw.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);
  } finally {
    source.close();
  }

  const verified = verifySnapshot(destPath, hexKey, relativePath);

  return {
    path: relativePath,
    kind: 'database',
    bytes: fs.statSync(destPath).size,
    sha256: await sha256File(destPath),
    familyId,
    userVersion: verified.userVersion,
    tables: verified.tables,
  };
}

function encryptFile(source: string, dest: string, passphrase: string): void {
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = scryptSync(passphrase, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = fs.readFileSync(source);
  const encrypted = Buffer.concat([cipher.update(body), cipher.final()]);
  fs.writeFileSync(dest, Buffer.concat([CIPHER_MAGIC, salt, iv, cipher.getAuthTag(), encrypted]));
  if (dest !== source) fs.rmSync(source, { force: true });
}

export function decryptFile(source: string, dest: string, passphrase: string): void {
  const raw = fs.readFileSync(source);
  if (raw.subarray(0, CIPHER_MAGIC.length).compare(CIPHER_MAGIC) !== 0) {
    throw new Error('not a CribList encrypted backup (bad magic)');
  }
  let offset = CIPHER_MAGIC.length;
  const salt = raw.subarray(offset, (offset += SALT_BYTES));
  const iv = raw.subarray(offset, (offset += IV_BYTES));
  const tag = raw.subarray(offset, (offset += TAG_BYTES));
  const key = scryptSync(passphrase, salt, 32);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  fs.writeFileSync(dest, Buffer.concat([decipher.update(raw.subarray(offset)), decipher.final()]));
}

export interface RestoreOptions {
  archivePath: string;
  /** The data directory: registry.db and db/ are installed here. */
  restoreDir: string;
  masterKeyHex?: string;
  passphrase?: string;
}

export interface RestoreResult {
  databases: number;
  entries: ManifestEntry[];
}

/**
 * Reject any archive entry that would land outside the extraction directory.
 * The archive is operator-supplied, but a stray `../` in a manifest must never
 * be able to write across the filesystem during a restore.
 */
function safeEntryPath(relativePath: string): string {
  const normalised = relativePath.split(path.sep).join('/');
  if (
    normalised.length === 0 ||
    normalised.startsWith('/') ||
    normalised.split('/').some((part) => part === '..' || part === '')
  ) {
    throw new Error(`unsafe path in backup manifest: ${JSON.stringify(relativePath)}`);
  }
  return normalised;
}

function removeSqliteSidecars(target: string): void {
  // A stale -wal or -shm next to a freshly restored database can make SQLite
  // replay someone else's journal, so they are removed with the old file.
  fs.rmSync(`${target}-wal`, { force: true });
  fs.rmSync(`${target}-shm`, { force: true });
}

/**
 * Decrypt (if passphrased), extract, and verify a backup archive. Verification
 * reopens every restored database with its derived key and runs
 * integrity_check, so a restore is proven before the original is touched.
 *
 * Restore is meant for a stopped API: install replaces registry.db and every
 * db/<familyId>.db in place.
 */
export async function restoreBackup(options: RestoreOptions): Promise<RestoreResult> {
  const masterKeyHex = options.masterKeyHex ?? getMasterKeyHex();
  const started = Date.now();
  fs.mkdirSync(options.restoreDir, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(options.restoreDir, '.restore-'));

  try {
    let source = options.archivePath;
    if (options.passphrase) {
      const plain = path.join(workDir, 'backup.tar.gz');
      decryptFile(options.archivePath, plain, options.passphrase);
      source = plain;
    }

    const { execFile } = await import('node:child_process');
    try {
      const proc = await execFile('tar', ['-xzf', source, '-C', workDir], { timeout: 300_000 });
      for (const stream of [proc.stdout, proc.stderr]) {
        if (!stream) continue;
        for await (const _ of stream) {
        }
      }
    } catch (error) {
      throw new Error(`tar extraction failed (is GNU/BSD tar installed?): ${String(error)}`);
    }

    const manifestPath = path.join(workDir, 'MANIFEST.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error('MANIFEST.json missing from archive — not a CribList backup');
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BackupManifest;

    for (const entry of manifest.entries) {
      safeEntryPath(entry.path);
      if (entry.kind !== 'database') continue;
      const hexKey =
        entry.path === REGISTRY_FILE
          ? deriveKey(masterKeyHex, REGISTRY_INFO, REGISTRY_INFO)
          : deriveKey(masterKeyHex, entry.familyId ?? '', FAMILY_INFO);
      verifySnapshot(path.join(workDir, entry.path), hexKey, entry.path);
    }

    // Install only after every check passed, so a corrupt archive never wipes
    // what it was meant to replace. Each file is copied to a sibling temp name
    // and renamed over the target, which is atomic within the data directory.
    for (const entry of manifest.entries) {
      const rel = safeEntryPath(entry.path);
      const from = path.join(workDir, rel);
      const to = path.join(options.restoreDir, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const incoming = `${to}.incoming-${process.pid}`;
      fs.copyFileSync(from, incoming);
      removeSqliteSidecars(to);
      fs.renameSync(incoming, to);
    }

    const databases = manifest.entries.filter((e) => e.kind === 'database').length;
    log.info('restore verified', {
      event: 'restore_verified',
      databases,
      durationMs: Date.now() - started,
    });

    return { databases, entries: manifest.entries };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Back up every database under the data directory into a single gzipped tar.
 * The archive is self-describing via an embedded MANIFEST.json.
 */
export async function backupDataDir(options: BackupOptions): Promise<BackupResult> {
  const started = Date.now();
  const dataDir = options.dataDir ?? getDataDir();
  const masterKeyHex = options.masterKeyHex ?? getMasterKeyHex();
  const now = options.now ?? new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');

  const stageDir = path.join(options.destinationDir, `.stage-${stamp}`);
  fs.mkdirSync(stageDir, { recursive: true });

  const entries: ManifestEntry[] = [];
  const tarEntries: TarEntry[] = [];

  try {
    // Registry first: it routes every family, so losing it orphans all the
    // rest even if the per-family files survive.
    const registrySrc = path.join(dataDir, REGISTRY_FILE);
    if (fs.existsSync(registrySrc)) {
      const rel = REGISTRY_FILE;
      const dest = path.join(stageDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      entries.push(
        await snapshotDatabase(
          registrySrc,
          dest,
          deriveKey(masterKeyHex, REGISTRY_INFO, REGISTRY_INFO),
          rel,
          undefined,
        ),
      );
      tarEntries.push({ name: rel, sourcePath: dest, size: fs.statSync(dest).size });
    }

    const familyRoot = path.join(dataDir, FAMILY_DIR);
    const familyFiles = fs.existsSync(familyRoot)
      ? fs.readdirSync(familyRoot).filter((f) => f.endsWith('.db')).sort()
      : [];
    for (const file of familyFiles) {
      const familyId = file.slice(0, -'.db'.length);
      const rel = `${FAMILY_DIR}/${file}`;
      const dest = path.join(stageDir, rel);
      // Salt is the familyId and info is the shared 'criblist:db' label — both
      // must match namespaces.ts or the snapshot will not open.
      entries.push(
        await snapshotDatabase(
          path.join(familyRoot, file),
          dest,
          deriveKey(masterKeyHex, familyId, FAMILY_INFO),
          rel,
          familyId,
        ),
      );
      tarEntries.push({ name: rel, sourcePath: dest, size: fs.statSync(dest).size });
    }

    const manifest: BackupManifest = {
      manifestVersion: 1,
      createdAt: now.toISOString(),
      encrypted: Boolean(options.passphrase),
      totals: {
        databases: entries.length,
        bytes: entries.reduce((sum, e) => sum + e.bytes, 0),
      },
      entries,
    };

    // The manifest records paths, sizes and hashes only. CRIBLIST_MASTER_KEY
    // must never reach a backup or a log line; it is stored separately, as
    // db-core.ts already warns.
    const manifestPath = path.join(stageDir, 'MANIFEST.json');
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    tarEntries.push({
      name: 'MANIFEST.json',
      sourcePath: manifestPath,
      size: fs.statSync(manifestPath).size,
    });

    const archivePath = path.join(options.destinationDir, `criblist-backup-${stamp}.tar.gz`);
    await writeTarGz(tarEntries, archivePath);
    if (options.passphrase) encryptFile(archivePath, archivePath, options.passphrase);

    log.info('backup complete', {
      event: 'backup_complete',
      archivePath,
      databases: manifest.totals.databases,
      bytes: manifest.totals.bytes,
      encrypted: manifest.encrypted,
      durationMs: Date.now() - started,
    });

    return { archivePath, manifest };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

export const BACKUP_GLOB = /^criblist-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.tar\.gz$/;

/**
 * Delete the oldest `criblist-backup-*.tar.gz` files, keeping only the `keep`
 * newest, so an unattended cron job cannot fill its volume. Returns the
 * archives that were removed.
 */
export function pruneBackups(backupDir: string, keep: number): string[] {
  const archives = fs
    .readdirSync(backupDir, { withFileTypes: true })
    .filter((e) => e.isFile() && BACKUP_GLOB.test(e.name))
    .map((e) => ({ name: e.name, mtime: statMtime(path.join(backupDir, e.name)) }))
    .sort((a, b) => a.mtime - b.mtime);

  const doomed = archives.slice(0, Math.max(0, archives.length - keep));
  for (const entry of doomed) {
    fs.rmSync(path.join(backupDir, entry.name), { force: true });
  }
  if (doomed.length > 0) {
    log.info('pruned old backups', {
      event: 'backup_prune',
      removed: doomed.map((d) => d.name),
      kept: archives.length - doomed.length,
    });
  }
  return doomed.map((d) => d.name);
}

function statMtime(filePath: string): number {
  return fs.statSync(filePath).mtime.getTime();
}