import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkLatestRelease,
  compareVersions,
  downloadVerifiedUpdate,
  parseReleaseLocation,
  parseSha256,
  platformAsset,
  releasePageUrl,
} from '../src/updater';

test('semver comparison, release location parsing and asset naming', () => {
  assert.equal(compareVersions('0.1.1', '0.1.0'), 1);
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0);
  assert.equal(compareVersions('0.1.0', '0.1.0-preview.1'), 1);
  assert.equal(compareVersions('0.1.0-preview.2', '0.1.0-preview.1'), 1);
  assert.equal(compareVersions('0.2.0', '0.1.99'), 1);

  assert.equal(
    parseReleaseLocation('/chenxicore/spec-pilot/releases/tag/v0.2.3'),
    '0.2.3',
  );
  assert.throws(() => parseReleaseLocation('https://evil.example/releases/tag/v0.2.3'));
  assert.throws(() => parseReleaseLocation('/chenxicore/spec-pilot/releases/tag/latest'));

  assert.equal(platformAsset('0.2.3', 'darwin', 'arm64'), 'SpecPilot-0.2.3-macOS-arm64.dmg');
  assert.equal(platformAsset('0.2.3', 'darwin', 'x64'), 'SpecPilot-0.2.3-macOS-x64.dmg');
  assert.equal(platformAsset('0.2.3', 'win32', 'x64'), 'SpecPilot-Setup-0.2.3-Windows-x64.exe');
  assert.equal(platformAsset('0.2.3', 'linux', 'x64'), undefined);

  assert.equal(
    releasePageUrl('0.2.3'),
    'https://github.com/chenxicore/spec-pilot/releases/tag/v0.2.3',
  );
  assert.equal(releasePageUrl(), 'https://github.com/chenxicore/spec-pilot/releases/latest');

  const sampleHash = 'a'.repeat(64);
  assert.equal(parseSha256(`${sampleHash}  SpecPilot-0.2.3-macOS-arm64.dmg\n`, 'SpecPilot-0.2.3-macOS-arm64.dmg'), sampleHash);
  assert.throws(() => parseSha256(`${sampleHash}  other.dmg`, 'SpecPilot-0.2.3-macOS-arm64.dmg'));
  assert.throws(() => parseSha256('not-a-hash', 'SpecPilot-0.2.3-macOS-arm64.dmg'));
});

test('loopback updater checks 302 latest tag, verifies SHA-256, and fails closed on mismatch or foreign redirect', async (t) => {
  const payload = Buffer.from('fake-specpilot-installer-payload');
  const goodHash = createHash('sha256').update(payload).digest('hex');
  const badHash = '0'.repeat(64);
  let mode: 'ok' | 'bad_hash' | 'evil_redirect' | 'not_found' = 'ok';

  const server = createServer((req, res) => {
    const url = req.url ?? '';
    if (url === '/releases/latest') {
      if (mode === 'not_found') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(302, { Location: '/releases/tag/v0.2.0' }).end();
      return;
    }
    if (url === '/releases/download/v0.2.0/SpecPilot-0.2.0-macOS-arm64.dmg.sha256') {
      const hash = mode === 'bad_hash' ? badHash : goodHash;
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end(`${hash}  SpecPilot-0.2.0-macOS-arm64.dmg\n`);
      return;
    }
    if (url === '/releases/download/v0.2.0/SpecPilot-0.2.0-macOS-arm64.dmg') {
      if (mode === 'evil_redirect') {
        res.writeHead(302, { Location: 'https://evil.example/payload.dmg' }).end();
        return;
      }
      res.writeHead(302, { Location: '/cdn/SpecPilot-0.2.0-macOS-arm64.dmg' }).end();
      return;
    }
    if (url === '/cdn/SpecPilot-0.2.0-macOS-arm64.dmg') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(payload);
      return;
    }
    res.writeHead(404).end();
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const repoUrl = `http://127.0.0.1:${addr.port}`;

  // 1. Update available
  const info = await checkLatestRelease({
    currentVersion: '0.1.0',
    platform: 'darwin',
    arch: 'arm64',
    repoUrl,
  });
  assert.equal(info.updateAvailable, true);
  assert.equal(info.latestVersion, '0.2.0');
  assert.equal(info.assetName, 'SpecPilot-0.2.0-macOS-arm64.dmg');
  assert.equal(info.canDownload, true);

  // 2. Already up to date
  const upToDate = await checkLatestRelease({
    currentVersion: '0.2.0',
    platform: 'darwin',
    arch: 'arm64',
    repoUrl,
  });
  assert.equal(upToDate.updateAvailable, false);

  // 3. Verified download succeeds and matches SHA-256
  const destRoot = mkdtempSync(join(tmpdir(), 'sp-upd-test-'));
  t.after(() => rmSync(destRoot, { recursive: true, force: true }));
  const downloaded = await downloadVerifiedUpdate({
    version: '0.2.0',
    platform: 'darwin',
    arch: 'arm64',
    repoUrl,
    destRoot,
  });
  assert.equal(downloaded.sha256, goodHash);
  assert.deepEqual(readFileSync(downloaded.file), payload);

  // 4. SHA-256 mismatch fails closed and deletes partial download
  mode = 'bad_hash';
  await assert.rejects(
    downloadVerifiedUpdate({
      version: '0.2.0',
      platform: 'darwin',
      arch: 'arm64',
      repoUrl,
      destRoot,
    }),
    /SHA-256/,
  );

  // 5. Foreign host redirect is rejected before downloading
  mode = 'evil_redirect';
  await assert.rejects(
    downloadVerifiedUpdate({
      version: '0.2.0',
      platform: 'darwin',
      arch: 'arm64',
      repoUrl,
      destRoot,
    }),
    /白名单/,
  );

  // 6. 404 (no formal release yet) gracefully reports up to date
  mode = 'not_found';
  const none = await checkLatestRelease({
    currentVersion: '0.1.0',
    platform: 'darwin',
    arch: 'arm64',
    repoUrl,
  });
  assert.equal(none.updateAvailable, false);
  assert.equal(existsSync(downloaded.file), true);
});
