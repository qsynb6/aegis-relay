// Checks whether a newer GitHub main commit changes any runtime or deployment files.
// Pure doc/image/test commits (README.md, CHANGELOG.md, docs/**, .github/**, test/**)
// do not trigger a false "new version available" alert in the panel.
export const UPDATE_REPO = 'qsynb6/aegis-relay';
export const RUNTIME_UPDATE_RE = /^(?:src|web|scripts|deploy)\/|^(?:package\.json|package-lock\.json|Dockerfile(?:\.[a-z0-9-]+)?|compose(?:\.[a-z0-9-]+)?\.yml)$/i;
const SHA_RE = /^[0-9a-f]{40}$/;

export function isRuntimeUpdatePath(filePath) {
  return RUNTIME_UPDATE_RE.test(String(filePath || '').replace(/^\/+/, ''));
}

export function isDocsOnlyCompare(compare) {
  if (!compare || typeof compare !== 'object') return false;
  if (compare.status !== 'ahead') return false;
  const files = compare.files;
  if (!Array.isArray(files) || files.length === 0 || files.length >= 300) return false;
  for (const f of files) {
    if (!f || typeof f !== 'object') return false;
    if (typeof f.filename !== 'string' || !f.filename) return false;
    if (isRuntimeUpdatePath(f.filename)) return false;
    if (f.previous_filename && isRuntimeUpdatePath(f.previous_filename)) return false;
  }
  return true;
}

export function createUpdateChecker({
  fetch,
  repo = UPDATE_REPO,
  now = () => Date.now(),
  readCurrent = () => '',
  compareRetryMs = 5 * 60_000,
} = {}) {
  let state = { sha: '', at: 0, error: '', compareKey: '', compareAt: 0, docsOnly: false };

  async function check(maxAge = 30 * 60_000) {
    const currentRaw = String(readCurrent() || '').trim();
    const current = SHA_RE.test(currentRaw) ? currentRaw : '';
    const ts = now();
    let { sha, at, error, compareKey, compareAt, docsOnly } = state;

    if (ts - at >= maxAge) {
      try {
        const raw = (await fetch(`https://api.github.com/repos/${repo}/commits/main`, {
          maxBytes: 256,
          accept: 'application/vnd.github.sha',
          timeout: 8000,
        })).toString('utf8').trim();
        sha = SHA_RE.test(raw) ? raw : '';
        error = '';
        at = ts;
      } catch (err) {
        sha = state.sha;
        at = ts - 25 * 60_000;
        error = String(err?.message || '检查失败');
      }
    }

    if (!current || !sha || sha === current) {
      compareKey = '';
      compareAt = 0;
      docsOnly = false;
    } else {
      const key = `${current}:${sha}`;
      const needCompare = key !== compareKey && (ts - compareAt >= Math.min(maxAge, compareRetryMs) || compareAt === 0);
      if (needCompare) {
        try {
          const raw = await fetch(`https://api.github.com/repos/${repo}/compare/${current}...${sha}`, {
            maxBytes: 1024 * 1024,
            accept: 'application/vnd.github+json',
            timeout: 8000,
          });
          const data = JSON.parse(raw.toString('utf8'));
          docsOnly = isDocsOnlyCompare(data);
          compareKey = key;
          compareAt = ts;
        } catch {
          // Conservative fallback: keep surfacing the update if compare fails.
          docsOnly = false;
          compareKey = '';
          compareAt = ts;
        }
      }
    }

    state = { sha, at, error, compareKey, compareAt, docsOnly };
    return state;
  }

  return { check, get: () => state };
}
