// Updates from GitHub releases. This is the only file that goes online.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BYTES = 500 * 1024 * 1024;
export const run = promisify(execFile);
export const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));

const parts = (v) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
export function isNewer(a, b) {
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

export function createUpdater({ version, repo, asset, apply, restart, blocked, get = fetch }) {
  const s = { version, phase: 'idle', latest: null, newer: false, percent: 0, error: null };
  const page = `https://github.com/${repo}/releases`;
  const headers = { 'User-Agent': 'NightLatch' };
  let tag = null;

  async function ask(url, { seconds = 20, missing = 'There are no releases on GitHub yet.', ...extra } = {}) {
    let res;
    try { res = await get(url, { headers: { ...headers, ...extra }, signal: AbortSignal.timeout(seconds * 1000) }); } catch { throw new Error('Could not reach GitHub. Check your connection and try again.'); }
    if (res.status === 404) throw new Error(missing);
    if (res.status === 403 || res.status === 429) throw Object.assign(new Error('GitHub is busy. Try again in an hour.'), { busy: true });
    if (!res.ok) throw new Error(`GitHub answered with an error (${res.status}). Try again later.`);
    return res;
  }

  async function newest() {
    try {
      return (await (await ask(`https://api.github.com/repos/${repo}/releases/latest`, { Accept: 'application/vnd.github+json' })).json()).tag_name;
    } catch (e) {
      if (!e.busy) throw e;
      // That address only answers 60 times an hour for everyone on the same wifi.
      // The releases page has no such limit, and it forwards to the newest one.
      const res = await get(`${page}/latest`, { headers, redirect: 'manual', signal: AbortSignal.timeout(20000) }).catch(() => null);
      const tagged = /\/releases\/tag\/([^/?#]+)$/.exec(res?.headers.get('location') || '')?.[1];
      if (!tagged) throw e;
      return decodeURIComponent(tagged);
    }
  }

  async function check() {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) throw new Error('This copy is not linked to a GitHub project yet.');
    const found = await newest();
    if (!parts(found || '')) throw new Error('The newest release has a version number NightLatch does not understand.');
    tag = found;
    s.latest = found.replace(/^v/, '');
    s.newer = isNewer(found, version);
  }

  // a release shows up on GitHub a minute or two before its files do
  const half = 'That version is still being put up on GitHub. Try again in a few minutes.';
  async function download(folder) {
    const from = `${page}/download/${tag}`;
    const sums = await (await ask(`${from}/SHA256SUMS.txt`, { missing: half })).text();
    const want = sums.split('\n').map((l) => l.trim().split(/\s+\*?/)).find(([, name]) => name === asset)?.[0];
    if (!/^[0-9a-f]{64}$/.test(want || '')) throw new Error('This release has no download for your version of NightLatch.');
    const res = await ask(`${from}/${asset}`, { seconds: 15 * 60, missing: half });
    const total = Number(res.headers.get('content-length')) || 0;
    const hash = createHash('sha256');
    let size = 0, tooBig = null;
    const file = path.join(folder, asset);
    const watch = new Transform({ transform(chunk, _e, done) {
      size += chunk.length;
      if (size > MAX_BYTES) { tooBig = new Error('The download is far bigger than it should be.'); done(tooBig); return; }
      hash.update(chunk);
      if (total) s.percent = Math.min(100, Math.round((size / total) * 100));
      done(null, chunk);
    } });
    try { await pipeline(Readable.fromWeb(res.body), watch, createWriteStream(file, { mode: 0o600 })); } catch (e) {
      throw tooBig || new Error(e.code === 'ENOSPC' ? 'There is not enough free space to download the update.' : 'The download stopped halfway. Check your connection and try again.');
    }
    if (hash.digest('hex') !== want) throw new Error('The download does not match the release, so it was thrown away. Try again.');
    return file;
  }

  async function guarded(phase, job) {
    if (!['idle', 'error'].includes(s.phase)) return;
    Object.assign(s, { phase, error: null, percent: 0 });
    try { await job(); } catch (e) { Object.assign(s, { phase: 'error', error: e.message }); }
  }

  return {
    state: () => ({ ...s, page: repo ? page : null }),
    check: () => guarded('checking', async () => { await check(); s.phase = 'idle'; }),
    install: () => guarded('downloading', async () => {
      const reason = await blocked?.();
      if (reason) throw new Error(reason);
      await check();
      if (!s.newer) { s.phase = 'idle'; return; }
      const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'nightlatch-'));
      try {
        const file = await download(folder);
        s.phase = 'installing';
        await apply(file, s.latest);
        s.phase = 'restarting';
      } finally {
        // not fs.rm: electron treats app.asar as a folder and chokes on it
        await run('/bin/rm', ['-rf', folder]).catch(() => {});
      }
      setTimeout(restart, 1200); // give the page time to see the last state
    }),
  };
}

// browser version
export async function sourceBlocked(root = ROOT) {
  const cloned = await fs.stat(path.join(root, '.git')).then(() => true, () => false);
  return cloned ? 'This copy was cloned with git. Run "git pull" in its folder, then start it again.' : null;
}

export async function applySource(file, version, root = ROOT) {
  const work = await fs.mkdtemp(path.join(root, '.update-'));
  const old = path.join(work, 'old'), fresh = path.join(work, 'nightlatch');
  const swapped = [];
  try {
    await run('tar', ['-xzf', file, '-C', work]);
    const pkg = await readJson(path.join(fresh, 'package.json'));
    if (pkg.name !== 'nightlatch' || pkg.version !== version) throw new Error('The download is not the version it says it is.');
    await fs.mkdir(old);
    for (const name of await fs.readdir(fresh)) {
      const step = { name, had: false };
      swapped.push(step);
      try { await fs.rename(path.join(root, name), path.join(old, name)); step.had = true; } catch (e) { if (e.code !== 'ENOENT') throw e; }
      await fs.rename(path.join(fresh, name), path.join(root, name));
    }
  } catch (e) {
    // roll back
    for (const { name, had } of swapped.reverse()) {
      if (!had) { if (await fs.stat(path.join(fresh, name)).then(() => false, () => true)) await fs.rm(path.join(root, name), { recursive: true, force: true }); continue; }
      await fs.rm(path.join(root, name), { recursive: true, force: true });
      await fs.rename(path.join(old, name), path.join(root, name));
    }
    throw e;
  } finally { await fs.rm(work, { recursive: true, force: true }); }
}

// mac app
export function appBlocked(bundle) {
  if (!bundle.endsWith('.app')) return 'This copy is running from source. Update the folder instead.';
  if (/^\/Volumes\/|\/AppTranslocation\//.test(bundle)) return 'Move NightLatch to your Applications folder first, then open it from there.';
  return null;
}

export async function applyApp(file, version, bundle, exec = run) {
  const team = async (p) => /TeamIdentifier=(\S+)/.exec((await exec('/usr/bin/codesign', ['-dv', p])).stderr)?.[1];
  const plist = async (p, key) => (await exec('/usr/bin/plutil', ['-extract', key, 'raw', path.join(p, 'Contents', 'Info.plist')])).stdout.trim();
  const out = path.join(path.dirname(file), 'out');
  await exec('/usr/bin/ditto', ['-xk', file, out]);
  const name = (await fs.readdir(out)).find((n) => n.endsWith('.app'));
  if (!name) throw new Error('The new version is damaged, so it was not installed.');
  const fresh = path.join(out, name);

  await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', fresh]).catch(() => { throw new Error('The new version is damaged, so it was not installed.'); });
  if (await plist(fresh, 'CFBundleIdentifier') !== await plist(bundle, 'CFBundleIdentifier') || await plist(fresh, 'CFBundleShortVersionString') !== version) throw new Error('The download is not the version it says it is.');
  // if this copy has a developer signature, the update needs the same one
  const mine = await team(bundle);
  if (mine && mine !== 'not' && mine !== await team(fresh)) throw new Error('The new version is signed by someone else, so it was not installed.');

  const next = path.join(path.dirname(bundle), '.nightlatch-new.app');
  const old = path.join(path.dirname(bundle), '.nightlatch-old.app');
  const bin = (p) => exec('/bin/rm', ['-rf', p]);
  await bin(next); await bin(old);
  try {
    await exec('/usr/bin/ditto', [fresh, next]);
    await exec('/bin/mv', [bundle, old]);
    try { await exec('/bin/mv', [next, bundle]); } catch (e) { await exec('/bin/mv', [old, bundle]); throw e; }
  } catch {
    await bin(next).catch(() => {});
    throw new Error('macOS did not let NightLatch replace itself. Use the Terminal command below instead.');
  }
  await bin(old).catch(() => {});
}

// It used to be called Nightlatch, and updating keeps the old file name. Returns the new path if it renamed it.
export function fixName(bundle, { readdirSync, renameSync }) {
  const folder = path.dirname(bundle), right = path.join(folder, 'NightLatch.app');
  if (path.basename(bundle).toLowerCase() !== 'nightlatch.app') return null;
  try {
    // ask the folder, not the path. macOS opens it whichever way you spell it
    const names = readdirSync(folder);
    if (!names.includes('Nightlatch.app') || names.includes('NightLatch.app')) return null;
    renameSync(path.join(folder, 'Nightlatch.app'), right);
    return right;
  } catch { return null; }
}
