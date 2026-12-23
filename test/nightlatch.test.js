import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { scryptSync } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as box from '../public/js/crypto.js';
import * as t from '../public/js/tools.js';
import { createApi } from '../core/api.js';
import { serve } from '../core/server.js';

const fast = () => ({ ...box.newKdf(), N: 2 ** 14 });
const secret = (s, kdf = fast()) => ({ raw: box.stretch(s, kdf).slice(0, 32), kdf });
const keysFor = (pw, phrase) => box.newKeys({ password: secret(pw), recovery: phrase && secret(phrase) });
const unlock = (env, name, s) => box.openSlot(env, name, box.stretch(s, box.kdfOf(env, name)));

test('key stretching matches Node\'s own scrypt', () => {
  const kdf = box.newKdf();
  const ours = box.stretch('correct horse', kdf);
  const theirs = scryptSync('correct horse', Buffer.from(kdf.salt, 'base64'), 64, { N: kdf.N, r: 8, p: 1, maxmem: 2 ** 30 });
  assert.deepEqual(Buffer.from(ours), theirs);
});

test('seals and opens, and nothing readable is left in the file', async () => {
  const keys = await keysFor('hunter2 but longer');
  const env = await box.seal({ items: [{ title: 'Fernway', password: 's3cret!' }] }, keys);
  assert.doesNotMatch(JSON.stringify(env), /Fernway|s3cret|hunter2/);
  assert.equal((await box.open(env, keys)).items[0].password, 's3cret!');
  assert.notEqual((await box.seal({}, keys)).iv, (await box.seal({}, keys)).iv);
});

test('rejects a wrong password and any tampering', async () => {
  const keys = await keysFor('right password', 'right phrase');
  const env = await box.seal({ items: [] }, keys);
  await assert.rejects(unlock(env, 'password', 'wrong password'), box.WrongPassword);
  const flip = Buffer.from(env.ct, 'base64'); flip[3] ^= 1;
  await assert.rejects(box.open({ ...env, ct: flip.toString('base64') }, keys), box.BadVault); // the keys were right, so it says damaged
  await assert.rejects(box.open({ ...env, writeTag: 'AAAA' }, keys), box.BadVault);
  await assert.rejects(box.open({ ...env, slots: { password: env.slots.password } }, keys), box.BadVault);
  const swapped = { ...env, slots: { password: env.slots.recovery, recovery: env.slots.password } };
  await assert.rejects(unlock(swapped, 'password', 'right phrase'), box.WrongPassword);
  const cost = (N) => ({ ...env, slots: { password: { ...env.slots.password, kdf: { ...env.slots.password.kdf, N } } } });
  assert.throws(() => box.checkEnvelope(cost(2)), box.BadVault);
  assert.throws(() => box.checkEnvelope(cost(2 ** 30)), box.BadVault);
});

test('password and recovery phrase each open the vault, and only their own slot', async () => {
  const env = await box.seal({ items: ['x'] }, await keysFor('the password', 'one two three'));
  for (const [name, s] of [['password', 'the password'], ['recovery', 'one two three']]) {
    assert.deepEqual((await box.open(env, await unlock(env, name, s))).items, ['x']);
  }
  await assert.rejects(unlock(env, 'password', 'one two three'), box.WrongPassword);
  await assert.rejects(unlock(env, 'recovery', 'the password'), box.WrongPassword);
});

test('new keys leave the old password slot useless', async () => {
  const before = await box.seal({}, await keysFor('old one'));
  const after = await box.seal({ secret: 1 }, await keysFor('new one'));
  const oldKeys = await unlock(before, 'password', 'old one');
  await assert.rejects(box.open(after, oldKeys), box.BadVault);
  await assert.rejects(box.open({ ...after, slots: before.slots }, oldKeys), box.BadVault);
});

test('recovery phrases forgive layout, not words', () => {
  assert.equal(box.cleanPhrase(' 1. Orbit  2. velvet,\ncactus '), 'orbit velvet cactus');
  assert.ok(box.looksLikePhrase('a b c d e f g h')); assert.ok(!box.looksLikePhrase('a b c'));
});

test('still opens vaults made by version 0.1.0', async () => {
  const { envelope, password } = JSON.parse(await readFile(new URL('./v1-vault.json', import.meta.url), 'utf8'));
  box.checkEnvelope(envelope);
  const keys = await unlock(envelope, 'password', password);
  assert.ok(keys.old);
  assert.equal((await box.open(envelope, keys)).items[0].title, 'From the old version');
  await assert.rejects(box.open(envelope, await unlock(envelope, 'password', 'nope')), box.WrongPassword);
});

test('one-time codes match the RFC 6238 examples', async () => {
  const s = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const at = async (sec, extra = '') => (await t.totp(`otpauth://totp/x?secret=${s}&digits=8${extra}`, sec * 1000)).code;
  assert.equal(await at(59), '94287082');
  assert.equal(await at(1111111109), '07081804');
  assert.equal(await at(20000000000), '65353130');
  const s256 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA';
  assert.equal((await t.totp(`otpauth://totp/x?secret=${s256}&digits=8&algorithm=SHA256`, 59000)).code, '46119246');
  assert.throws(() => t.parseTotp('not valid 189'));
});

test('generator honours its options', () => {
  for (let i = 0; i < 200; i++) {
    const p = t.generate({ length: 8 });
    assert.equal(p.length, 8);
    assert.match(p, /[a-z]/); assert.match(p, /[A-Z]/); assert.match(p, /\d/); assert.match(p, /[^\w]|_/);
    assert.match(t.generate({ upper: false, digits: false, symbols: false }), /^[a-z]{20}$/);
  }
  assert.equal(t.generate({ mode: 'words', words: 5 }, ['one', 'two']).split('-').length, 5);
  const seen = new Set(Array.from({ length: 500 }, () => t.randomInt(7)));
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3, 4, 5, 6]);
});

test('imports browser exports and survives a round trip', () => {
  const chrome = 'name,url,username,password,note\r\nFernway,https://www.fernway.test/login,harry,"a,""b""\nc",\r\n';
  const [i] = t.importCsv(chrome);
  assert.deepEqual([i.title, i.username, i.password, i.type], ['Fernway', 'harry', 'a,"b"\nc', 'login']);
  assert.equal(t.importCsv(t.exportCsv([i]))[0].password, i.password);
  const safari = 'Title,URL,Username,Password,Notes,OTPAuth\nPost,https://post.test,h,pw,,otpauth://totp/a?secret=GEZDGNBV\n';
  assert.match(t.importCsv(safari)[0].totp, /^otpauth/);
  const bit = 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,Bank,,,0,https://bank.test,me,pw,\n';
  assert.equal(t.importCsv(bit)[0].username, 'me');
  assert.throws(() => t.importCsv('a,b\n1,2'));
});

test('only web links are ever opened', () => {
  assert.equal(t.hostOf(undefined), '');
  assert.equal(t.safeUrl('fernway.test'), 'https://fernway.test/');
  assert.equal(t.safeUrl('localhost:3000/x'), 'https://localhost:3000/x');
  for (const bad of ['javascript:alert(1)', 'javascript://x%0aalert(1)', 'file:///etc/passwd', 'data://x', '']) assert.equal(t.safeUrl(bad), null);
});

test('merging keeps the newest edit and does not revive deleted items', () => {
  const a = { items: [{ id: '1', title: 'old', updatedAt: 1, usedAt: 9 }, { id: '2', purged: true, updatedAt: 5 }], settings: { updatedAt: 1 } };
  const b = { items: [{ id: '1', title: 'new', updatedAt: 2 }, { id: '2', title: 'zombie', updatedAt: 3 }, { id: '3', updatedAt: 1 }], settings: { updatedAt: 2, autoLock: 1 } };
  for (const m of [t.merge(a, b), t.merge(b, a)]) {
    const by = Object.fromEntries(m.items.map((i) => [i.id, i]));
    assert.equal(by[1].title, 'new'); assert.equal(by[1].usedAt, 9); assert.ok(by[2].purged); assert.ok(by[3]); assert.equal(m.settings.autoLock, 1);
  }
});

test('health finds weak, reused and old passwords', () => {
  const now = Date.now();
  const mk = (id, password, passwordAt = now) => ({ id, type: 'login', password, passwordAt });
  const r = t.health([mk(1, 'aa'), mk(2, 'longenough'), mk(3, 'longenough'), mk(4, 'different!', 1)], (p) => (p.length < 5 ? 1 : 4), now);
  assert.deepEqual([r.weak, r.reused, r.old].map((l) => l.map((i) => i.id)), [[1], [2, 3], [4]]);
});

// server
const raw = (port, opts) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/', ...opts }, (res) => {
    let body = ''; res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', reject); req.end(opts.body);
});

test('server stores the vault safely and turns strangers away', async (ctx) => {
  const dir = path.join(await mkdtemp(path.join(os.tmpdir(), 'nl-')), 'vault');
  const { url, close } = await serve(createApi({ dir }), 0);
  ctx.after(close);
  const port = Number(new URL(url).port);
  const H = { 'x-nightlatch': '1' };
  const call = (method, headers = {}, body) => raw(port, { method, path: '/api/vault', headers: { ...H, ...headers }, body: body && JSON.stringify(body) });

  assert.equal((await call('GET')).status, 404);
  const keys = await keysFor('master one');
  const env = await box.seal({ items: [] }, keys);
  const made = await call('PUT', { 'if-none-match': '*' }, env);
  assert.equal(made.status, 200);
  assert.equal((await stat(path.join(dir, 'vault.json'))).mode & 0o777, 0o600);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);

  assert.equal((await call('PUT', { 'if-none-match': '*' }, env)).status, 412, 'cannot create over an existing vault');
  assert.equal((await call('PUT', { 'if-match': made.headers.etag }, env)).status, 403, 'cannot save without the write key');
  const next = await box.seal({ items: [1] }, keys);
  const auth = { 'x-write-key': keys.writeKey };
  const saved = await call('PUT', { ...auth, 'if-match': made.headers.etag }, next);
  assert.equal(saved.status, 200);
  assert.equal((await call('PUT', { ...auth, 'if-match': made.headers.etag }, env)).status, 412, 'stale copy is refused');
  assert.equal((await call('PUT', { ...auth, 'if-match': saved.headers.etag }, { junk: 1 })).status, 400);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'vault.json'), 'utf8')), next);
  const [copy] = await readdir(path.join(dir, 'backup', 'daily'));
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'backup', 'daily', copy), 'utf8')), env);

  const aside = (headers = H) => raw(port, { method: 'POST', path: '/api/vault/set-aside', headers, body: '{}' });
  assert.equal((await aside({})).status, 403);
  assert.equal((await aside()).status, 200);
  const kept = (await readdir(dir)).find((f) => f.startsWith('old-vault-'));
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, kept), 'utf8')), next, 'the old vault is kept');
  const safe = await box.seal({ items: [] }, await keysFor('master two', 'some phrase'));
  assert.equal((await call('PUT', { 'if-none-match': '*' }, safe)).status, 200);
  assert.equal((await aside()).status, 409, 'a vault with a phrase stays put');

  // attachments
  const id = crypto.randomUUID();
  const now = JSON.parse(await readFile(path.join(dir, 'vault.json'), 'utf8'));
  const own = { 'x-write-key': (await unlock(now, 'password', 'master two')).writeKey };
  const att = (method, headers = {}, body, name = id) => raw(port, { method, path: `/api/file/${name}`, headers: { ...H, ...headers }, body });
  const { key, data } = await box.sealFile(new TextEncoder().encode('passport scan'), id);
  assert.ok(!Buffer.from(data).includes('passport'));
  assert.equal((await att('PUT', {}, Buffer.from(data))).status, 403, 'needs an unlocked vault');
  assert.equal((await att('PUT', own, Buffer.from(data))).status, 200);
  assert.deepEqual(new Uint8Array(await readFile(path.join(dir, 'files', id))), data);
  assert.equal(new TextDecoder().decode(await box.openFile(data, key, id)), 'passport scan');
  await assert.rejects(box.openFile(data, key, crypto.randomUUID()), /damaged/);
  assert.equal((await att('PUT', own, 'overwrite')).status, 200);
  assert.deepEqual(new Uint8Array(await readFile(path.join(dir, 'files', id))), data, 'never overwritten');
  assert.equal((await att('GET')).status, 200);
  assert.equal((await att('DELETE')).status, 403);
  assert.equal((await att('DELETE', own)).status, 200);
  assert.deepEqual(await readdir(path.join(dir, 'files')), [`${id}.removed`]);
  assert.equal((await att('GET')).status, 200, 'kept for a while, backups may need it');
  assert.equal((await att('GET', {}, undefined, crypto.randomUUID())).status, 404);
  for (const bad of ['..%2fvault.json', `${id}.removed`]) assert.equal((await att('GET', {}, undefined, bad)).status, 404);

  assert.equal((await raw(port, { path: '/api/vault', headers: {} })).status, 403, 'header required');
  assert.equal((await raw(port, { path: '/api/vault', headers: { ...H, host: 'evil.test' } })).status, 421, 'DNS rebinding');
  assert.equal((await call('GET', { origin: 'https://evil.test' })).status, 403);
  assert.equal((await call('GET', { 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await call('OPTIONS', { origin: 'https://evil.test' })).headers['access-control-allow-origin'], undefined);
  await writeFile(path.join(dir, 'x.js'), 'no');
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2f..%2fcore/api.js', '/%00.js', '/%zz']) {
    assert.ok((await raw(port, { path: p })).status >= 400, p);
  }
  const page = await raw(port, {});
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'none'/);
  assert.equal((await raw(port, { path: '/api/clipboard', method: 'POST', headers: H, body: '{}' })).status, 404, 'app-only');
});

test('asking for changes is cheap, and still notices them', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nl-'));
  const handle = createApi({ dir });
  const get = (tag) => handle(new Request('http://localhost/api/vault', { headers: { 'X-Nightlatch': '1', ...(tag && { 'If-None-Match': tag }) } }));
  await writeFile(path.join(dir, 'vault.json'), '{"a":1}');
  const first = (await get()).headers.get('etag');
  assert.equal((await get(first)).status, 304); assert.equal((await get('"old"')).status, 200);
  await writeFile(path.join(dir, 'vault.json'), '{"a":2}'); // same size, changed by hand
  const second = await get(first);
  assert.equal(second.status, 200); assert.notEqual(second.headers.get('etag'), first);
});

test('addresses with ports and commas', () => {
  assert.equal(t.hostOf('router.lan:8443'), 'router.lan'); assert.equal(t.hostOf('localhost:3000/x'), 'localhost');
  const [a, b] = t.importCsv('name,url,username,password\nA,"https://a.com/x,y",u,p\nB,"https://b.com,https://c.com",u,p\n');
  assert.equal(a.url, 'https://a.com/x,y'); assert.equal(b.url, 'https://b.com');
  assert.throws(() => t.parseTotp('otpauth://'), /not a valid setup key/);
});

test('the app and the browser version cannot overwrite each other', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nl-'));
  const [app, web] = [createApi({ dir }), createApi({ dir })];
  const keys = await keysFor('first pass');
  const put = (handle, doc, match) => handle(new Request('http://localhost/api/vault', {
    method: 'PUT', body: JSON.stringify(doc),
    headers: { 'X-Nightlatch': '1', 'X-Write-Key': keys.writeKey, ...(match ? { 'If-Match': match } : { 'If-None-Match': '*' }) },
  }));
  const first = await put(app, await box.seal({ items: [] }, keys));
  const tag = first.headers.get('etag');
  for (let i = 0; i < 20; i++) {
    const [a, b] = await Promise.all([box.seal({ items: [`a${i}`] }, keys), box.seal({ items: [`b${i}`] }, keys)]);
    const now = (await app(new Request('http://localhost/api/vault', { headers: { 'X-Nightlatch': '1' } }))).headers.get('etag');
    const done = await Promise.all([put(app, a, now), put(web, b, now)]);
    assert.deepEqual(done.map((r) => r.status).sort(), [200, 412], 'one saves, the other is told to merge first');
  }
  assert.ok(tag);
});

test('the automatic backup keeps everything, and only lets go of what was deleted', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nl-')), copy = await mkdtemp(path.join(os.tmpdir(), 'nl-copy-'));
  let version = '1.2.3';
  const api = createApi({ dir, copyTo: () => copy, updater: { state: () => ({ version }) } });
  const keys = await keysFor('pw');
  const H = { 'X-Nightlatch': '1', 'X-Write-Key': keys.writeKey };
  const call = async (method, where, body, headers = H) => { const r = await api(new Request(`http://localhost${where}`, { method, headers, body: body && JSON.stringify(body) })); return [r.status, await r.json().catch(() => null), r.headers.get('etag')]; };
  const ls = (...p) => readdir(path.join(...p)).then((l) => l.sort(), () => []);
  const [, , tag] = await call('PUT', '/api/vault', await box.seal({ n: 1 }, keys), { ...H, 'If-None-Match': '*' });
  const doc = { backupKey: box.newBackupKey() }; const k = await box.backupKeyFor(doc.backupKey);
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const entry = async (id, at, more = {}) => ({ id, at, ...(await box.sealEntry({ id, title: 'T', ...more }, k)) });
  const key = await box.sealBackupKey(doc, keys);

  assert.equal((await call('POST', '/api/backup/sync', { key, write: [await entry(ids[0], 5)] }, { 'X-Nightlatch': '1' }))[0], 403, 'needs the unlocked vault');
  for (const bad of [{ write: [{ id: '../x', at: 1, iv: 'AA==', ct: 'AA==' }] }, { write: [{ ...(await entry(ids[0], 5)), at: -1 }] }, { retire: ['../../vault.json'] }, { key: { ...key, key: {} } }]) assert.equal((await call('POST', '/api/backup/sync', bad))[0], 400);
  const [, first] = await call('POST', '/api/backup/sync', { key, write: [await entry(ids[0], 5), await entry(ids[1], 7)] });
  assert.deepEqual(first.active, [[ids[0], 5], [ids[1], 7]]); assert.equal(first.key.id, await box.backupId(doc.backupKey));
  assert.deepEqual(await ls(copy, 'NightLatch backup', 'active'), await ls(dir, 'backup', 'active'));

  // a newer copy replaces the old one, deleting moves it, and nothing active can be removed
  await call('POST', '/api/backup/sync', { write: [await entry(ids[0], 9, { title: 'New' })] });
  assert.deepEqual(await ls(dir, 'backup', 'active'), [`${ids[0]}.9.json`, `${ids[1]}.7.json`]);
  assert.equal((await call('POST', '/api/backup/remove', { ids: 'all' }))[0], 200); assert.equal((await ls(dir, 'backup', 'active')).length, 2, 'clearing never touches active');
  assert.equal((await call('POST', '/api/backup/remove', { ids: [ids[0]] }))[0], 200); assert.equal((await ls(dir, 'backup', 'active')).length, 2);
  await call('POST', '/api/backup/sync', { retire: [ids[1]] });
  assert.deepEqual([await ls(dir, 'backup', 'active'), await ls(dir, 'backup', 'non active')], [[`${ids[0]}.9.json`], [`${ids[1]}.7.json`]]);
  assert.deepEqual(await ls(copy, 'NightLatch backup', 'non active'), [`${ids[1]}.7.json`]);
  const [, kept] = await call('GET', '/api/backup/inactive'); assert.equal((await box.openEntry(kept.entries[0], k, ids[1])).title, 'T');
  await assert.rejects(box.openEntry(kept.entries[0], k, ids[0]), box.BadVault, 'a copy only opens as the item it was');
  await call('POST', '/api/backup/sync', { write: [await entry(ids[1], 11)] }); assert.deepEqual(await ls(dir, 'backup', 'non active'), [], 'back in the vault, so no longer in the deleted pile');
  await call('POST', '/api/backup/sync', { retire: [ids[1]] }); await call('POST', '/api/backup/remove', { ids: [ids[1]] });
  assert.deepEqual([await ls(dir, 'backup', 'non active'), await ls(copy, 'NightLatch backup', 'non active')], [[], []]);

  // the key beside the backup opens with the password, on its own
  const beside = JSON.parse(await readFile(path.join(copy, 'NightLatch backup', 'key.json'), 'utf8'));
  assert.equal((await box.open(beside.key, await unlock(beside.key, 'password', 'pw'))).backupKey, doc.backupKey);

  // a different vault can't take over the second copy, and gets told
  const other = { backupKey: box.newBackupKey() };
  assert.equal((await call('POST', '/api/backup/sync', { key: await box.sealBackupKey(other, keys), write: [] }))[0], 409, 'not over the top of this one');
  await call('POST', '/api/backup/set-aside', {}); const moved = (await ls(dir, 'backup')).find((n) => n.startsWith('old '));
  assert.deepEqual(await ls(dir, 'backup', moved, 'active'), [`${ids[0]}.9.json`], 'set aside whole, not deleted');
  const [, clash] = await call('POST', '/api/backup/sync', { key: await box.sealBackupKey(other, keys), write: [] });
  assert.match(clash.copy.error, /different vault/); assert.equal(JSON.parse(await readFile(path.join(copy, 'NightLatch backup', 'key.json'), 'utf8')).id, beside.id);
  assert.deepEqual(await ls(copy, 'NightLatch backup', 'active'), [`${ids[0]}.9.json`], 'the second copy keeps the old vault');

  // whole-vault copies: one a day, one before each version, and the old folder name is taken over
  await mkdir(path.join(dir, 'backups')); await writeFile(path.join(dir, 'backups', '2020-01-01.json'), 'old');
  version = '1.2.4';
  const again = createApi({ dir, updater: { state: () => ({ version }) } });
  const put2 = await again(new Request('http://localhost/api/vault', { method: 'PUT', headers: { ...H, 'If-Match': tag }, body: JSON.stringify(await box.seal({ n: 2 }, keys)) }));
  assert.equal(put2.status, 200);
  const daily = await ls(dir, 'backup', 'daily');
  assert.ok(daily.includes('before-1.2.4.json') && daily.some((n) => /^\d{4}-\d\d-\d\d\.json$/.test(n)), daily.join());
  assert.equal(JSON.parse(await readFile(path.join(dir, 'backup', 'daily', 'before-1.2.4.json'), 'utf8')).writeTag, keys.writeTag);

  // a broken vault file can be set aside even though it once had a recovery phrase
  await writeFile(path.join(dir, 'vault.json'), '{"format":"nightlatch-vault","v":2,"slots":{"recovery":{}');
  const [status, aside] = await call('POST', '/api/vault/set-aside', {}); assert.equal(status, 200); assert.match(aside.name, /^damaged-vault-/);
});
