import test from 'node:test';
import assert from 'node:assert/strict';
import { isRuntimeUpdatePath, isDocsOnlyCompare, createUpdateChecker } from '../src/panel-update.js';

const SHA_A = '307893e000000000000000000000000000000001';
const SHA_B = '2cc6ad5000000000000000000000000000000002';
const SHA_C = '9999999000000000000000000000000000000003';

test('isRuntimeUpdatePath distinguishes runtime/deploy files from docs and tests', () => {
  for (const p of ['src/server.js', 'web/style.css', 'scripts/bootstrap.sh', 'deploy/nginx.conf', 'package.json', 'Dockerfile', 'Dockerfile.agent', 'compose.yml', 'compose.agent.yml']) {
    assert.equal(isRuntimeUpdatePath(p), true, `expected runtime: ${p}`);
  }
  for (const p of ['README.md', 'CHANGELOG.md', 'LICENSE', 'SECURITY.md', 'docs/images/desktop-dark.png', 'docs/DEPLOYMENT.md', '.github/workflows/ci.yml', '.env.example', 'test/ui.test.js']) {
    assert.equal(isRuntimeUpdatePath(p), false, `expected non-runtime: ${p}`);
  }
});

test('isDocsOnlyCompare handles docs-only, runtime changes, renames, truncation, and non-ahead statuses', () => {
  assert.equal(isDocsOnlyCompare({ status: 'ahead', files: [{ filename: 'README.md' }, { filename: 'docs/images/desktop-dark.png' }] }), true);
  assert.equal(isDocsOnlyCompare({ status: 'ahead', files: [{ filename: 'README.md' }, { filename: 'src/server.js' }] }), false);
  assert.equal(isDocsOnlyCompare({ status: 'ahead', files: [{ filename: 'docs/old.js', previous_filename: 'src/old.js' }] }), false);
  assert.equal(isDocsOnlyCompare({ status: 'ahead', files: [] }), false);
  assert.equal(isDocsOnlyCompare({ status: 'ahead', files: Array.from({ length: 300 }, (_, i) => ({ filename: `docs/${i}.md` })) }), false);
  assert.equal(isDocsOnlyCompare({ status: 'diverged', files: [{ filename: 'README.md' }] }), false);
  assert.equal(isDocsOnlyCompare({ status: 'behind', files: [{ filename: 'README.md' }] }), false);
  assert.equal(isDocsOnlyCompare(null), false);
});

test('createUpdateChecker suppresses docs-only commits and caches compare calls', async () => {
  let time = 1_000_000_000;
  let calls = [];
  let head = SHA_B;
  let comparePayload = { status: 'ahead', files: [{ filename: 'README.md' }, { filename: 'docs/images/desktop-dark.png' }] };

  const checker = createUpdateChecker({
    now: () => time,
    readCurrent: () => SHA_A,
    fetch: async (url) => {
      calls.push(url);
      if (url.endsWith('/commits/main')) return Buffer.from(head);
      if (url.includes('/compare/')) return Buffer.from(JSON.stringify(comparePayload));
      throw new Error('unexpected url: ' + url);
    },
  });

  const s1 = await checker.check();
  assert.equal(s1.sha, SHA_B);
  assert.equal(s1.docsOnly, true);
  assert.equal(calls.length, 2);

  // Cached hit makes zero extra network calls.
  const s2 = await checker.check();
  assert.equal(s2.docsOnly, true);
  assert.equal(calls.length, 2);

  // Force refresh to a runtime commit immediately flips docsOnly to false.
  time += 20_000;
  head = SHA_C;
  comparePayload = { status: 'ahead', files: [{ filename: 'README.md' }, { filename: 'src/panel-update.js' }] };
  const s3 = await checker.check(15_000);
  assert.equal(s3.sha, SHA_C);
  assert.equal(s3.docsOnly, false);
  assert.equal(calls.length, 4);
});

test('createUpdateChecker falls back to showing update when compare API fails', async () => {
  let compareFails = true;
  let time = 1_000_000_000;
  const checker = createUpdateChecker({
    now: () => time,
    readCurrent: () => SHA_A,
    fetch: async (url) => {
      if (url.endsWith('/commits/main')) return Buffer.from(SHA_B);
      if (compareFails) throw new Error('rate limited');
      return Buffer.from(JSON.stringify({ status: 'ahead', files: [{ filename: 'README.md' }] }));
    },
  });

  const s1 = await checker.check();
  assert.equal(s1.sha, SHA_B);
  assert.equal(s1.docsOnly, false);

  // After retry backoff passes, a succeeding compare suppresses the alert.
  time += 6 * 60_000;
  compareFails = false;
  const s2 = await checker.check(30 * 60_000);
  assert.equal(s2.docsOnly, true);
});
