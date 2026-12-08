// src/tar.test.ts
// The tar writer is hand-rolled, so these tests are about the contract every
// tar implementation must honour: a gzip stream that an off-the-shelf `tar`
// can extract, with byte-identical contents and no leftover temp file.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256File, writeTarGz, type TarEntry } from './tar';

let root: string;
let sourceDir: string;
let extractDir: string;
let archivePath: string;

const FILES: Record<string, Buffer> = {
  'payload.bin': Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251)),
  'nested/empty.txt': Buffer.alloc(0),
  // Exactly one 512-byte block: the padding branch takes the other path here
  // than it does for an unaligned file.
  'nested/exact.bin': Buffer.alloc(512, 0x5a),
};

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

describe('writeTarGz + sha256File', () => {
  beforeAll(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'criblist-tar-test-'));
    sourceDir = path.join(root, 'source');
    extractDir = path.join(root, 'extract');
    archivePath = path.join(root, 'archive.tar.gz');
    mkdirSync(path.join(sourceDir, 'nested'), { recursive: true });
    mkdirSync(extractDir, { recursive: true });
    for (const [name, bytes] of Object.entries(FILES)) {
      writeFileSync(path.join(sourceDir, name), bytes);
    }
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('produces a gzip stream that tar extracts with identical bytes', async () => {
    const entries: TarEntry[] = Object.keys(FILES).map((name) => ({
      name,
      sourcePath: path.join(sourceDir, name),
      size: statSync(path.join(sourceDir, name)).size,
      mtime: new Date('2026-01-02T03:04:05Z'),
    }));

    await writeTarGz(entries, archivePath);

    // Gzip magic: 1f 8b.
    const head = readFileSync(archivePath).subarray(0, 2);
    expect([head[0], head[1]]).toEqual([0x1f, 0x8b]);

    // The intermediate uncompressed tar must be renamed away, not left behind.
    expect(existsSync(`${archivePath}.tmp-tar`)).toBe(false);

    execFileSync('tar', ['-xzf', archivePath, '-C', extractDir]);

    for (const [name, bytes] of Object.entries(FILES)) {
      const extracted = readFileSync(path.join(extractDir, name));
      expect(extracted.equals(bytes)).toBe(true);
    }
  }, 30_000);

  it('hashes a file with streaming SHA-256', async () => {
    for (const [name, bytes] of Object.entries(FILES)) {
      expect(await sha256File(path.join(sourceDir, name))).toBe(sha256(bytes));
    }
  });
});