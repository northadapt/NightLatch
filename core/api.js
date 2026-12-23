// Serves the page and stores the encrypted vault. Only ever sees ciphertext.
//
// What ends up in the vault folder:
//   vault.json           the vault
//   files/               attachments
//   backup/active/       one small file for every item in the vault right now
//   backup/non active/   items that were deleted for good, kept until the user clears them
//   backup/key.json      what opens those, locked with the master password like the vault is
//   backup/daily/        the whole vault as it was, the last 14 days it changed and before each new version
import { createHash, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_FILE = 26 * 1024 * 1024;
const BACKUPS_KEPT = 14;
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const ENTRY = new RegExp(`^(${UUID})\\.(\\d{1,16})\\.json$`);
const isId = (s) => typeof s === 'string' && new RegExp(`^${UUID}$`).test(s);
const KINDS = { active: 'active', inactive: 'non active' };
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

export function vaultDir() {
  if (process.env.NIGHTLATCH_DIR) return path.resolve(process.env.NIGHTLATCH_DIR);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Nightlatch', 'vault');
  return path.join(os.homedir(), '.nightlatch');
}

const sha = (data) => createHash('sha256').update(data).digest();
const etagOf = (data) => `"${sha(data).toString('hex')}"`;
const reply = (status, body, headers = {}) => new Response(body === null ? null : JSON.stringify(body), {
  status, headers: { ...HEADERS, 'Content-Type': 'application/json', ...headers },
});

const b64 = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max && /^[A-Za-z0-9+/]+=*$/.test(s);
function validEnvelope(e) {
  const kdf = (k) => k?.name === 'scrypt' && b64(k.salt, 128);
  const slot = (s) => kdf(s?.kdf) && b64(s.iv, 32) && b64(s.ct, 256);
  return e && e.format === 'nightlatch-vault' && b64(e.iv, 32) && b64(e.ct, MAX_BYTES) && b64(e.writeTag, 64)
    && (e.v === 1 ? kdf(e.kdf) : e.v === 2 && slot(e.slots?.password) && (e.slots.recovery === undefined || slot(e.slots.recovery)));
}

// The mac app and its browser version each get their own createApi, but they share a vault.
// Saves go through one line per vault file so they can't land on top of each other.
const lines = new Map();
function inLine(file, job) {
  const run = (lines.get(file) || Promise.resolve()).then(job);
  lines.set(file, run.catch(() => {}));
  return run;
}
let temps = 0;

const running = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// extras: things only the mac app can do
export function createApi({ dir = vaultDir(), extras = {}, updater, copyTo } = {}) {
  const file = path.join(dir, 'vault.json');

  const missing = (e) => { if (e.code === 'ENOENT') return null; throw e; };
  const read = () => fs.readFile(file).catch(missing);

  // the etag we last worked out, so "anything new?" doesn't mean reading the whole vault
  let known = { stamp: null, tag: null };
  const stampOf = (s) => `${s.ino}:${s.size}:${s.mtimeNs}`;
  const stamp = () => fs.stat(file, { bigint: true }).then(stampOf).catch(missing);

  let backedUp = null;
  async function backup(current) {
    const day = new Date().toISOString().slice(0, 10);
    if (backedUp === day) return;
    const folder = path.join(bdir, 'daily');
    await fs.mkdir(bdir, { recursive: true, mode: 0o700 });
    // it used to be a folder called backups, next to the vault
    await fs.rename(path.join(dir, 'backups'), folder).catch(() => {});
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const keep = (name) => fs.writeFile(path.join(folder, name), current, { flag: 'wx', mode: 0o600 }).catch((e) => { if (e.code !== 'EEXIST') throw e; });
    // one a day, taken before the first save
    await keep(`${day}.json`);
    // and one before each new version touches the vault. these are never cleared out
    const version = updater?.state().version;
    if (/^\d+\.\d+\.\d+$/.test(version || '')) await keep(`before-${version}.json`);
    const all = (await fs.readdir(folder)).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort();
    for (const old of all.slice(0, -BACKUPS_KEPT)) await fs.unlink(path.join(folder, old));
    backedUp = day;
  }

  // a crash or a force quit mid-save leaves its temp file behind. clear old ones out, once
  let swept = false;
  async function sweep() {
    if (swept) return;
    swept = true;
    for (const folder of [dir, files, bdir, path.join(bdir, KINDS.active)]) {
      for (const name of await fs.readdir(folder).catch(() => [])) {
        if (!/\.\d+(-\d+)?\.tmp$/.test(name)) continue;
        const old = path.join(folder, name);
        const age = Date.now() - (await fs.stat(old).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs;
        if (age > 60000) await fs.unlink(old).catch(() => {});
      }
    }
  }

  // write to a temp file then rename, so a crash can't leave half a file
  async function replace(to, data) {
    await sweep();
    await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
    const tmp = `${to}.${process.pid}-${++temps}.tmp`;
    const h = await fs.open(tmp, 'w', 0o600);
    try {
      try { await h.writeFile(data); await h.sync(); } finally { await h.close(); }
      await fs.rename(tmp, to);
    } catch (e) { await fs.unlink(tmp).catch(() => {}); throw e; }
  }

  // The app and "npm start" can be two programs on one vault. A lock file makes them take turns,
  // the same way inLine does inside one program.
  async function oneAtATime(job) {
    const lock = `${file}.lock`;
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    for (let tries = 0; ; tries++) {
      try { await fs.writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); break; } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        // left behind if whoever made it was killed. no need to wait for those
        const owner = Number(await fs.readFile(lock, 'utf8').catch(() => ''));
        const age = Date.now() - ((await fs.stat(lock).catch(missing))?.mtimeMs ?? Date.now());
        if (age > 5000 || tries > 400 || owner === process.pid || (owner > 0 && !running(owner))) await fs.unlink(lock).catch(missing);
        else await new Promise((r) => setTimeout(r, 15));
      }
    }
    try { return await job(); } finally { await fs.unlink(lock).catch(missing); }
  }

  const canWrite = (current, req) => {
    const tag = Buffer.from(JSON.parse(current).writeTag, 'base64');
    const proof = sha(Buffer.from(req.headers.get('x-write-key') || '', 'base64'));
    return tag.length === proof.length && timingSafeEqual(tag, proof);
  };

  // The automatic backup. Every item is its own file, named by its id and when it last changed,
  // so a listing is enough to see what is out of date.
  const bdir = path.join(dir, 'backup');
  let copyError = null;
  const names = async (root, kind) => (await fs.readdir(path.join(root, KINDS[kind])).catch(missing) || []).filter((n) => ENTRY.test(n));
  const keyOf = async (root) => { try { return JSON.parse(await fs.readFile(path.join(root, 'key.json'), 'utf8')); } catch { return null; } };
  const validKey = (k) => k && k.format === 'nightlatch-backup' && k.v === 1 && b64(k.id, 64) && validEnvelope(k.key);

  async function applyOps(root, { key, write = [], retire = [], remove = [] }) {
    const at = (kind, name = '') => path.join(root, KINDS[kind], name);
    for (const kind of Object.keys(KINDS)) await fs.mkdir(at(kind), { recursive: true, mode: 0o700 });
    if (key) await replace(path.join(root, 'key.json'), JSON.stringify(key));
    const have = { active: new Map(), inactive: new Map() };
    for (const kind of Object.keys(KINDS)) {
      for (const name of await names(root, kind)) {
        const id = ENTRY.exec(name)[1];
        have[kind].set(id, [...(have[kind].get(id) || []), name]);
      }
    }
    const drop = async (kind, id, except) => {
      for (const name of have[kind].get(id) || []) if (name !== except) await fs.unlink(at(kind, name)).catch(missing);
    };
    for (const e of write) {
      const name = `${e.id}.${e.at}.json`;
      const tmp = at('active', `.${name}.${process.pid}-${++temps}.tmp`);
      await fs.writeFile(tmp, JSON.stringify({ iv: e.iv, ct: e.ct }), { mode: 0o600 });
      await fs.rename(tmp, at('active', name));
      await drop('active', e.id, name);
      await drop('inactive', e.id);
      have.active.set(e.id, [name]);
      have.inactive.delete(e.id);
    }
    for (const id of retire) {
      const [newest, ...older] = (have.active.get(id) || []).sort((a, b) => ENTRY.exec(b)[2] - ENTRY.exec(a)[2]);
      if (!newest) continue;
      await drop('inactive', id);
      await fs.rename(at('active', newest), at('inactive', newest));
      await fs.utimes(at('inactive', newest), new Date(), new Date()).catch(() => {}); // when it was deleted
      for (const name of older) await fs.unlink(at('active', name)).catch(missing);
    }
    for (const id of remove === 'all' ? [...have.inactive.keys()] : remove) await drop('inactive', id);
  }

  // The second copy only ever gets what was asked for, plus anything it is missing.
  // It is never made to match by deleting, or losing the vault folder would empty the copy too.
  async function mirror(ops) {
    copyError = null;
    const to = copyTo?.();
    if (!to) return;
    try {
      const root = path.join(to, 'NightLatch backup');
      await fs.access(to);
      const [mine, theirs] = [await keyOf(bdir), await keyOf(root)];
      if (!mine) return;
      if (theirs && theirs.id !== mine.id) throw new Error('That folder already holds the backup of a different vault. Pick another one.');
      await applyOps(root, { ...ops, key: mine });
      for (const kind of Object.keys(KINDS)) {
        const there = new Set(await names(root, kind));
        for (const name of await names(bdir, kind)) {
          if (!there.has(name)) await fs.copyFile(path.join(bdir, KINDS[kind], name), path.join(root, KINDS[kind], name));
        }
      }
    } catch (e) {
      copyError = ['ENOENT', 'EACCES', 'EPERM', 'EROFS', 'ENOTDIR'].includes(e.code) ? 'The folder for the second copy cannot be reached. Is its drive plugged in?' : e.message;
    }
  }

  async function backupState() {
    const inactive = [];
    for (const name of await names(bdir, 'inactive')) {
      const [, id, at] = ENTRY.exec(name);
      const s = await fs.stat(path.join(bdir, KINDS.inactive, name)).catch(missing);
      if (s) inactive.push([id, Number(at), s.size, Math.round(s.mtimeMs)]);
    }
    return {
      key: await keyOf(bdir), folder: bdir, inactive,
      active: (await names(bdir, 'active')).map((n) => ENTRY.exec(n)).map(([, id, at]) => [id, Number(at)]),
      copy: copyTo ? { folder: copyTo() || null, error: copyError, canPick: Boolean(extras.copy) } : null,
    };
  }
  async function backupEntries(kind) {
    const entries = [];
    for (const name of await names(bdir, kind)) {
      const [, id, at] = ENTRY.exec(name);
      try { entries.push({ id, at: Number(at), ...JSON.parse(await fs.readFile(path.join(bdir, KINDS[kind], name), 'utf8')) }); } catch {} // unreadable, skip it
    }
    return entries;
  }
  const goodEntry = (e) => e && isId(e.id) && Number.isSafeInteger(e.at) && e.at >= 0 && b64(e.iv, 32) && b64(e.ct, MAX_BYTES);

  async function backupWrite(req, url) {
    const current = await read();
    let allowed = false;
    try { allowed = Boolean(current) && canWrite(current, req); } catch {}
    if (!allowed) return reply(403, { error: 'Unlock the vault first.' });
    let body;
    try { body = await req.json(); } catch { return reply(400, { error: 'Bad request.' }); }
    const before = await keyOf(bdir);
    if (url.pathname === '/api/backup/sync') {
      const ops = { key: body.key, write: body.write || [], retire: body.retire || [] };
      if ((ops.key && !validKey(ops.key)) || !Array.isArray(ops.write) || !ops.write.every(goodEntry) || !Array.isArray(ops.retire) || !ops.retire.every(isId)) return reply(400, { error: 'Bad request.' });
      // a backup never changes owner in place. the old one has to be set aside first
      if (ops.key && before && before.id !== ops.key.id) return reply(409, { error: 'That backup belongs to a different vault.' });
      await applyOps(bdir, ops);
      await mirror(ops);
    } else if (url.pathname === '/api/backup/remove') {
      // only ever from the deleted pile. there is no way to ask for an active one to go
      const remove = body.ids === 'all' ? 'all' : body.ids;
      if (remove !== 'all' && !(Array.isArray(remove) && remove.every(isId))) return reply(400, { error: 'Bad request.' });
      await applyOps(bdir, { remove });
      await mirror({ remove });
    } else if (url.pathname === '/api/backup/set-aside') {
      // a backup left by a different vault. keep it, out of the way
      const old = path.join(bdir, `old ${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`);
      await fs.mkdir(old, { recursive: true, mode: 0o700 });
      for (const name of [...Object.values(KINDS), 'key.json']) await fs.rename(path.join(bdir, name), path.join(old, name)).catch(missing);
    } else return reply(404, { error: 'Not found.' });
    return reply(200, await backupState());
  }

  // attachments, already encrypted by the page
  const files = path.join(dir, 'files');
  async function attachment(req, id) {
    const full = path.join(files, id);
    if (req.method === 'GET') {
      const data = await fs.readFile(full).catch(() => fs.readFile(`${full}.removed`)).catch(() => null);
      if (!data) return reply(404, { error: 'That file is missing.' });
      return new Response(data, { headers: { ...HEADERS, 'Content-Type': 'application/octet-stream' } });
    }
    const current = await read();
    if (!current || !canWrite(current, req)) return reply(403, { error: 'Unlock the vault first.' });
    if (req.method === 'PUT') {
      const data = Buffer.from(await req.arrayBuffer());
      if (data.length > MAX_FILE) return reply(413, { error: 'That file is too big.' });
      // ids are never reused, so if it's here already it's the same file
      if (!await fs.stat(full).catch(missing)) await replace(full, data);
      return reply(200, { ok: true });
    }
    if (req.method === 'DELETE') {
      // keep it as long as the daily backups, they might still point at it
      await fs.rename(full, `${full}.removed`).catch((e) => { if (e.code !== 'ENOENT') throw e; });
      await fs.utimes(`${full}.removed`, new Date(), new Date()).catch(() => {});
      for (const name of await fs.readdir(files).catch(() => [])) {
        const old = path.join(files, name);
        if (name.endsWith('.removed') && Date.now() - (await fs.stat(old)).mtimeMs > BACKUPS_KEPT * 864e5) await fs.unlink(old);
      }
      return reply(200, { ok: true });
    }
    return reply(405, { error: 'Not allowed.' });
  }

  async function putVault(req) {
    const text = await req.text();
    if (text.length > MAX_BYTES) return reply(413, { error: 'Vault is too large.' });
    let next;
    try { next = JSON.parse(text); } catch { return reply(400, { error: 'Bad request.' }); }
    if (!validEnvelope(next)) return reply(400, { error: 'Not a vault.' });

    const current = await read();
    if (current) {
      if (req.headers.get('if-match') !== etagOf(current)) return reply(412, { error: 'The vault changed somewhere else.' });
      let allowed;
      try { allowed = canWrite(current, req); } catch { return reply(500, { error: 'The vault file is damaged. Restore a backup.' }); }
      if (!allowed) return reply(403, { error: 'Unlock the vault before saving to it.' });
      await backup(current);
    } else if (req.headers.get('if-none-match') !== '*') {
      return reply(412, { error: 'The vault file is missing.' });
    }
    const data = JSON.stringify(next);
    await replace(file, data);
    return reply(200, { ok: true }, { ETag: etagOf(data) });
  }

  // renames the old vault, never deletes it
  async function setAside() {
    const current = await read();
    if (!current) return reply(404, { error: 'No vault yet.' });
    let whole = null;
    try { whole = JSON.parse(current); } catch {}
    const damaged = !validEnvelope(whole);
    if (!damaged && whole.slots?.recovery) return reply(409, { error: 'This vault has a recovery phrase. Use it to set a new password.' });
    const name = `${damaged ? 'damaged' : 'old'}-vault-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    await fs.rename(file, path.join(dir, name));
    return reply(200, { ok: true, name });
  }

  async function api(req, url) {
    // other sites can't send this without a preflight, and we never answer one
    if (req.headers.get('x-nightlatch') !== '1') return reply(403, { error: 'Forbidden.' });
    const site = req.headers.get('sec-fetch-site');
    if (site && site !== 'same-origin') return reply(403, { error: 'Forbidden.' });

    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /api/vault') {
      const same = (tag) => new Response(null, { status: 304, headers: { ...HEADERS, ETag: tag } });
      const asked = req.headers.get('if-none-match');
      const now = await stamp();
      if (now && now === known.stamp && asked === known.tag) return same(asked);
      const data = await read();
      if (!data) return reply(404, { error: 'No vault yet.' });
      const tag = etagOf(data);
      known = { stamp: now, tag };
      if (asked === tag) return same(tag);
      return new Response(data, { headers: { ...HEADERS, 'Content-Type': 'application/json', ETag: tag } });
    }
    if (route === 'PUT /api/vault') {
      return inLine(file, () => oneAtATime(() => putVault(req)));
    }
    if (route === 'POST /api/vault/set-aside') {
      return inLine(file, () => oneAtATime(setAside));
    }
    if (route === 'GET /api/backup') return reply(200, await backupState());
    // whole-vault copies, newest first. only offered when the vault itself won't open
    const DAILY = /^(\d{4}-\d\d-\d\d|before-\d+\.\d+\.\d+)\.json$/;
    if (route === 'GET /api/backup/daily') {
      const found = [];
      for (const folder of [path.join(bdir, 'daily'), path.join(dir, 'backups')]) {
        for (const name of (await fs.readdir(folder).catch(missing) || []).filter((n) => DAILY.test(n))) {
          const s = await fs.stat(path.join(folder, name)).catch(missing);
          if (s?.size) found.push({ name, at: Math.round(s.mtimeMs) });
        }
      }
      return reply(200, { copies: found.sort((a, b) => b.at - a.at).slice(0, 30) });
    }
    const daily = /^\/api\/backup\/daily\/([\w.-]+)$/.exec(url.pathname)?.[1];
    if (req.method === 'GET' && daily && DAILY.test(daily)) {
      const data = await fs.readFile(path.join(bdir, 'daily', daily)).catch(() => fs.readFile(path.join(dir, 'backups', daily))).catch(() => null);
      return data ? new Response(data, { headers: { ...HEADERS, 'Content-Type': 'application/json' } }) : reply(404, { error: 'That copy is gone.' });
    }
    if (route === 'GET /api/backup/active' || route === 'GET /api/backup/inactive') return reply(200, { entries: await backupEntries(url.pathname.split('/').pop()) });
    if (route === 'POST /api/backup/copy' && extras.copy) { await extras.copy(await req.json()); return reply(200, await backupState()); }
    if (req.method === 'POST' && url.pathname.startsWith('/api/backup/')) return inLine(bdir, () => backupWrite(req, url));
    const id = new RegExp(`^/api/file/(${UUID})$`).exec(url.pathname)?.[1];
    if (id) return attachment(req, id);
    if (route === 'GET /api/status') return reply(200, { file, app: false, version: updater?.state().version, ...(await extras.status?.()) });
    if (updater && route === 'GET /api/update') return reply(200, updater.state());
    if (updater && route === 'POST /api/update/check') { await updater.check(); return reply(200, updater.state()); }
    if (updater && route === 'POST /api/update/install') { updater.install(); return reply(200, updater.state()); }
    if (route === 'POST /api/clipboard' && extras.clipboard) {
      const { text, seconds } = await req.json();
      extras.clipboard(String(text), Number(seconds) || 0);
      return reply(200, { ok: true });
    }
    if (route === 'POST /api/web' && extras.web) return reply(200, await extras.web(Boolean((await req.json()).on)));
    if (route === 'POST /api/app' && extras.app) return reply(200, extras.app(await req.json()));
    return reply(404, { error: 'Not found.' });
  }

  async function asset(req, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(405, { error: 'Not allowed.' });
    let name;
    try { name = decodeURIComponent(url.pathname); } catch { return reply(400, { error: 'Bad request.' }); }
    const full = path.join(PUBLIC, name === '/' ? 'index.html' : name);
    const type = TYPES[path.extname(full)];
    if (!full.startsWith(PUBLIC + path.sep) || !type) return reply(404, { error: 'Not found.' });
    try {
      return new Response(await fs.readFile(full), { headers: { ...HEADERS, 'Content-Type': type } });
    } catch { return reply(404, { error: 'Not found.' }); }
  }

  return async function handle(req) {
    const url = new URL(req.url);
    try {
      return url.pathname.startsWith('/api/') ? await api(req, url) : await asset(req, url);
    } catch (e) {
      console.error(e.message);
      return reply(500, { error: 'Something went wrong reading or writing the vault file.' });
    }
  };
}
