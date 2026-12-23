// the unlocked vault, plus loading and saving
import * as box from './crypto.js';
import { merge, newId } from './tools.js';

const HEAD = { 'X-NightLatch': '1' };
export const DEFAULT_SETTINGS = { autoLock: 5, clipboard: 30, updatedAt: 0 };

let keys = null;
let etag = null;
let doc = null;
let saving = Promise.resolve();
let unsaved = 0;

export const store = {
  get doc() { return doc; },
  get unlocked() { return Boolean(keys); },
  get unsaved() { return unsaved > 0; },
  // the backup catches up at the next unlock if it gets cut off, so nothing has to wait for it
  get backingUp() { return backingUp; },
  get backupError() { return backupError; },
  get settings() { return { ...DEFAULT_SETTINGS, ...doc?.settings }; },
  live: () => doc.items.filter((i) => !i.purged && !i.trashedAt),
  trashed: () => doc.items.filter((i) => !i.purged && i.trashedAt),
  find: (id) => doc.items.find((i) => i.id === id && !i.purged),
};

function stretch(password, kdf) {
  return new Promise((resolve, reject) => {
    const w = new Worker('/js/kdf-worker.js', { type: 'module' });
    const done = (fn, v) => { w.terminate(); fn(v); };
    w.onmessage = ({ data }) => (data.error ? done(reject, new Error(data.error)) : done(resolve, data.out));
    w.onerror = () => done(reject, new Error('The unlock step could not start. Reload and try again.'));
    w.postMessage({ password, kdf });
  });
}
async function secretKey(secret, kdf = box.newKdf()) {
  return { raw: (await stretch(secret, kdf)).slice(0, 32), kdf };
}

async function openWith(envelope, name, secret) {
  const k = await box.openSlot(envelope, name, await stretch(secret, box.kdfOf(envelope, name)));
  return { envelope, keys: k, doc: await box.open(envelope, k) };
}
// accepts the password or the recovery phrase
async function openAny(envelope, secret) {
  try { return await openWith(envelope, 'password', secret); } catch (e) {
    if (!(e instanceof box.WrongPassword) || !envelope.slots?.recovery || !box.looksLikePhrase(secret)) throw e;
    return openWith(envelope, 'recovery', box.cleanPhrase(secret));
  }
}

// we keep the key made from the phrase inside the vault, so changing the password doesn't break it
const recoveryOf = (d) => (d.recovery ? { raw: box.fromB64(d.recovery.raw), kdf: d.recovery.kdf } : null);

export async function api(path, body) {
  const res = await fetch(path, body === undefined ? { headers: HEAD } : { method: 'POST', headers: HEAD, body: JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.json()).error);
  return res.json();
}

async function load(have) {
  const res = await fetch('/api/vault', { headers: have ? { ...HEAD, 'If-None-Match': have } : HEAD });
  if (res.status === 304) return { etag: have };
  if (res.status === 404) return null;
  if (!res.ok) throw new Error((await res.json()).error);
  let envelope;
  try { envelope = box.checkEnvelope(await res.json()); } catch { throw Object.assign(new Error('The vault file is damaged.'), { damaged: true }); }
  return { envelope, etag: res.headers.get('ETag') };
}
export async function peek() {
  let found = null, damaged = false;
  try { found = await load(); } catch (e) { if (!e.damaged) throw e; damaged = true; }
  // only worth asking when the vault can't be opened
  const backup = found ? null : await api('/api/backup').catch(() => null);
  const daily = found || backup?.key ? [] : (await api('/api/backup/daily').catch(() => ({ copies: [] }))).copies;
  return { exists: Boolean(found), damaged, recovery: Boolean(found?.envelope.slots?.recovery), backup: backup?.key ? backup.active.length : 0, daily };
}

async function push(envelope, match, writeKey) {
  const headers = { ...HEAD, 'X-Write-Key': writeKey };
  if (match) headers['If-Match'] = match; else headers['If-None-Match'] = '*';
  const res = await fetch('/api/vault', { method: 'PUT', headers, body: JSON.stringify(envelope) });
  if (res.ok) return res.headers.get('ETag');
  const e = new Error((await res.json().catch(() => ({}))).error || 'Could not save.');
  e.conflict = res.status === 412;
  throw e;
}

export async function create(password) {
  const k = await box.newKeys({ password: await secretKey(password) });
  const fresh = { items: [], settings: { ...DEFAULT_SETTINGS } };
  etag = await push(await box.seal(fresh, k), null, k.writeKey);
  keys = k; doc = fresh;
  backupSoon();
}

const current = async () => {
  const found = await load();
  if (!found) throw new Error('The vault file is missing.');
  return found;
};

// new vault key, same recovery phrase
async function rekey(from, tag, nextDoc, password) {
  const k = await box.newKeys({ password, recovery: recoveryOf(nextDoc) });
  etag = await push(await box.seal(nextDoc, k), tag, from.writeKey);
  // something may have been edited while that was saving
  keys = k; doc = { ...nextDoc, ...doc, recovery: nextDoc.recovery };
  rekeyed();
  backupSoon();
}

export async function unlock(password) {
  const found = await current();
  const got = await openWith(found.envelope, 'password', password);
  if (got.keys.old) { await rekey(got.keys, found.etag, got.doc, await secretKey(password)); return; }
  ({ keys, doc } = got);
  etag = found.etag;
  backupSoon();
}

export async function resetWithPhrase(phrase, next) {
  const found = await current();
  let got;
  try { got = await openWith(found.envelope, 'recovery', box.cleanPhrase(phrase)); } catch (e) {
    if (e instanceof box.WrongPassword) throw new box.WrongPassword('That phrase did not open the vault. Check the words and their order.');
    throw e;
  }
  await rekey(got.keys, found.etag, got.doc, await secretKey(next));
}

export class PasswordChanged extends Error {}

// true if another window saved something new
async function pull() {
  const found = await load(etag);
  if (!found) throw new Error('The vault file is missing.');
  if (found.etag === etag) return false;
  let theirs;
  if (found.envelope.writeTag !== keys.writeTag) throw new PasswordChanged('The master password or recovery phrase was changed in another window. Unlock again.');
  try { theirs = await box.open(found.envelope, keys); } catch { throw new PasswordChanged('The vault changed in another window. Unlock again.'); }
  doc = merge(doc, theirs);
  etag = found.etag;
  backupSoon();
  return true;
}

// one at a time, in order
function inTurn(job) {
  const run = saving.then(job);
  saving = run.catch(() => {});
  return run;
}
function enqueue(job) {
  unsaved++;
  return inTurn(job).finally(() => { unsaved--; });
}

async function commit() {
  for (let tries = 0; ; tries++) {
    try { etag = await push(await box.seal(doc, keys), etag, keys.writeKey); backupSoon(); return; } catch (e) {
      if (!e.conflict || tries > 4) throw e;
      await pull();
    }
  }
}
// a save that hasn't started yet will pick up this change too
let next = null;
export function save() {
  next ??= enqueue(() => { next = null; return commit(); });
  return next;
}

export const sync = async () => (keys && !unsaved ? inTurn(pull) : false);

export function put(item) {
  if (!item?.id) return Promise.reject(new Error('That item was deleted.'));
  const fresh = { ...item, updatedAt: Date.now() };
  const at = doc.items.findIndex((i) => i.id === item.id);
  if (at < 0) doc.items.push(fresh); else doc.items[at] = fresh;
  return save();
}
export function putMany(items) { doc.items.push(...items); return save(); }
export function touch(id) { const i = store.find(id); if (i) { i.usedAt = Date.now(); return save(); } return saving; }
// The backup keeps a copy of these, and their attachments stay on disk for it, until the user clears them there.
export function purge(ids) {
  leaving.push(...doc.items.filter((i) => ids.includes(i.id) && !i.purged)); // in case the backup hasn't seen them yet
  doc.items = doc.items.map((i) => (ids.includes(i.id) ? { id: i.id, purged: true, updatedAt: Date.now() } : i));
  return save();
}
export function setSettings(patch) { doc.settings = { ...store.settings, ...patch, updatedAt: Date.now() }; return save(); }

// attachments
export const MAX_FILE = 25 * 1024 * 1024;
const MAX_FILES = 200 * 1024 * 1024;

async function sendFile(id, data) {
  const res = await fetch(`/api/file/${id}`, { method: 'PUT', headers: { ...HEAD, 'X-Write-Key': keys.writeKey }, body: data });
  if (!res.ok) throw new Error((await res.json()).error);
}
async function fetchFile(id) {
  const res = await fetch(`/api/file/${id}`, { headers: HEAD });
  if (!res.ok) throw new Error((await res.json()).error);
  return new Uint8Array(await res.arrayBuffer());
}
async function dropFiles(files) {
  for (const f of files) await fetch(`/api/file/${f.id}`, { method: 'DELETE', headers: { ...HEAD, 'X-Write-Key': keys.writeKey } }).catch(() => {});
}

export async function addFile(itemId, file) {
  if (file.size > MAX_FILE) throw new Error(`${file.name} is over 25 MB.`);
  const used = doc.items.flatMap((i) => i.files || []).reduce((n, f) => n + f.size, 0);
  if (used + file.size > MAX_FILES) throw new Error('Attachments are limited to 200 MB in total.');
  const id = newId();
  const { key, data } = await box.sealFile(new Uint8Array(await file.arrayBuffer()), id);
  await sendFile(id, data);
  const item = store.find(itemId);
  if (!item) { await dropFiles([{ id }]); throw new Error('That item was deleted.'); }
  try { await put({ ...item, files: [...(item.files || []), { id, name: file.name, type: file.type, size: file.size, key }] }); } catch (e) {
    await dropFiles([{ id }]); // or it sits on disk with nothing pointing at it
    throw e;
  }
}
export const readFile = async (f) => box.openFile(await fetchFile(f.id), f.key, f.id);
export async function removeFile(itemId, fileId) {
  const item = store.find(itemId);
  if (!item) return;
  await put({ ...item, files: (item.files || []).filter((f) => f.id !== fileId) });
  await dropFiles([{ id: fileId }]);
}

async function prove(secret, message) {
  const { envelope } = await current();
  try { return await openAny(envelope, secret); } catch (e) {
    throw e instanceof box.WrongPassword ? new box.WrongPassword(message) : e;
  }
}
export async function changePassword(secret, fresh) {
  await prove(secret, 'That is not your current password or recovery phrase.');
  const password = await secretKey(fresh);
  return enqueue(async () => { await pull(); await rekey(keys, etag, doc, password); });
}

export const hasRecovery = () => Boolean(doc?.recovery);
export const checkPassword = async (password) => {
  try { await openWith((await current()).envelope, 'password', password); } catch (e) {
    throw e instanceof box.WrongPassword ? new box.WrongPassword('That is not your master password.') : e;
  }
};
export async function setRecovery(masterPassword, phrase) {
  await checkPassword(masterPassword);
  const password = await secretKey(masterPassword);
  const { raw, kdf } = await secretKey(box.cleanPhrase(phrase));
  return enqueue(async () => {
    await pull();
    await rekey(keys, etag, { ...doc, recovery: { raw: box.toB64(raw), kdf } }, password);
  });
}

// encrypted backups
export async function exportVault() {
  const out = await box.seal(doc, keys);
  const files = {};
  for (const f of doc.items.flatMap((i) => i.files || [])) {
    try { files[f.id] = box.toB64(await fetchFile(f.id)); } catch {} // missing on disk, nothing to back up
  }
  return Object.keys(files).length ? { ...out, files } : out;
}
async function restoreFiles(backup) {
  const wanted = new Set(backup.doc.items.flatMap((i) => i.files || []).map((f) => f.id));
  for (const [id, data] of Object.entries(backup.files || {})) if (wanted.has(id)) await sendFile(id, box.fromB64(data));
}

export async function openBackup(text, secret) {
  let envelope, files;
  try { ({ files, ...envelope } = JSON.parse(text)); box.checkEnvelope(envelope); } catch { throw new box.BadVault('That is not a NightLatch backup.'); }
  return { ...(await openAny(envelope, secret)), files };
}
export async function restoreFresh(backup) {
  etag = await push(backup.envelope, null, backup.keys.writeKey);
  ({ keys, doc } = backup);
  await restoreFiles(backup);
  backupSoon();
}
export async function mergeBackup(backup) {
  const before = store.live().length;
  await restoreFiles(backup);
  // a backup is how you get back something you deleted for good, so here it beats the delete marker
  const gone = new Set(doc.items.filter((i) => i.purged).map((i) => i.id));
  const items = backup.doc.items.map((i) => (gone.has(i.id) && !i.purged ? { ...i, updatedAt: Date.now() } : i));
  doc = merge(doc, { ...backup.doc, items, settings: null });
  await save();
  return store.live().length - before;
}

// automatic backup
// After every save, anything the backup is missing or has an old copy of is sent over.
let backed = null; // what the backup holds: id -> when that copy was made
let leaving = []; // just deleted for good
let backupTimer, backingUp = false, backupAgain = false, backupError = null, keyStale = true;
const backupPost = async (path, body) => {
  const res = await fetch(path, { method: 'POST', headers: { ...HEAD, 'X-Write-Key': keys.writeKey }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'The backup could not be written.');
  return res.json();
};
function backupSoon() {
  clearTimeout(backupTimer);
  backingUp = true;
  backupTimer = setTimeout(backupNow, 400);
}
async function backupNow() {
  if (!keys) { backingUp = false; return; }
  if (backupNow.busy) { backupAgain = true; return; }
  backupNow.busy = true;
  try {
    if (!doc.backupKey) { doc.backupKey = box.newBackupKey(); await save(); }
    const mine = await box.backupId(doc.backupKey);
    if (!backed) {
      let there = await api('/api/backup');
      // left behind by some other vault. it gets moved aside, never thrown away
      if (there.key && there.key.id !== mine) there = await backupPost('/api/backup/set-aside', {});
      backed = new Map(there.active);
      keyStale = there.key?.key.writeTag !== keys.writeTag;
    }
    const k = await box.backupKeyFor(doc.backupKey);
    const live = doc.items.filter((i) => !i.purged);
    const write = [];
    for (const i of live) if (backed.get(i.id) !== (i.updatedAt || 0)) write.push({ id: i.id, at: i.updatedAt || 0, ...(await box.sealEntry(i, k)) });
    const here = new Set(live.map((i) => i.id));
    // something added and deleted in the same breath still gets its copy
    const going = leaving.filter((i) => !here.has(i.id));
    for (const i of going) if (backed.get(i.id) !== (i.updatedAt || 0)) write.push({ id: i.id, at: i.updatedAt || 0, ...(await box.sealEntry(i, k)) });
    const retire = [...new Set([...backed.keys(), ...going.map((i) => i.id)])].filter((id) => !here.has(id));
    if (write.length || retire.length || keyStale) {
      const forKeys = keys;
      await backupPost('/api/backup/sync', { key: keyStale ? await box.sealBackupKey(doc, forKeys) : undefined, write, retire });
      if (forKeys === keys) keyStale = false;
      for (const e of write) backed.set(e.id, e.at);
      for (const id of retire) backed.delete(id);
      leaving = leaving.filter((i) => !going.includes(i));
      deletedCache = null;
    }
    backupError = null;
  } catch (e) { backupError = e.message; backed = null; }
  backupNow.busy = false;
  if (backupAgain) { backupAgain = false; backupSoon(); } else { backingUp = false; afterBackup(); }
}

let afterBackup = () => {};
export const onBackup = (fn) => { afterBackup = fn; };

// the copy of the key that sits beside the backup has to follow a new password or phrase
const rekeyed = () => { keyStale = true; };

export const backupInfo = () => api('/api/backup');
export async function chooseCopy(change) {
  await api('/api/backup/copy', change);
  return backupPost('/api/backup/sync', {}); // fills the new folder straight away
}

// things that were deleted for good, newest first
let deletedCache = null;
export async function deleted() {
  // another window may have changed it, so ask what's there. opening them all again is the slow part
  const { inactive } = await api('/api/backup');
  const sig = JSON.stringify(inactive);
  if (deletedCache?.sig === sig) return deletedCache;
  const { entries } = await api('/api/backup/inactive');
  const k = await box.backupKeyFor(doc.backupKey);
  const when = new Map(inactive.map(([id, , size, at]) => [id, { size, at }]));
  const list = [];
  for (const e of entries) {
    try { list.push({ item: await box.openEntry(e, k, e.id), ...when.get(e.id) }); } catch {} // not ours, or damaged
  }
  deletedCache = Object.assign(list.sort((a, b) => b.at - a.at), { sig });
  return deletedCache;
}
export async function bringBack(id) {
  const found = (await deleted()).find((d) => d.item.id === id);
  if (!found) throw new Error('That copy is no longer in the backup.');
  const { trashedAt, ...item } = found.item;
  deletedCache = null;
  await put(item);
}
// frees the space: the copy and any files that belonged to it
export async function forget(ids) {
  const list = await deleted();
  const going = ids === 'all' ? list : list.filter((d) => ids.includes(d.item.id));
  const inUse = new Set(doc.items.flatMap((i) => i.files || []).map((f) => f.id));
  await dropFiles(going.flatMap((d) => d.item.files || []).filter((f) => !inUse.has(f.id)));
  deletedCache = null;
  await backupPost('/api/backup/remove', { ids: ids === 'all' ? 'all' : going.map((d) => d.item.id) });
}

// the vault file is gone or broken and there is no item backup: fall back on the newest whole copy that opens
export async function restoreDaily(copies, secret, damaged) {
  let wrong = null;
  for (const { name, at } of copies) {
    let opened;
    try { opened = await openBackup(await (await fetch(`/api/backup/daily/${name}`, { headers: HEAD })).text(), secret); } catch (e) {
      if (e instanceof box.WrongPassword) wrong ??= e; // an older copy may be from before a password change
      continue;
    }
    if (damaged) await api('/api/vault/set-aside', {});
    await restoreFresh(opened);
    return { at, items: store.live().length };
  }
  throw wrong || new box.BadVault('None of the daily copies could be read.');
}

// the vault file is gone or broken: build a new one out of the backup
export async function restoreFromBackup(secret, damaged) {
  const there = await api('/api/backup');
  if (!there.key) throw new Error('There is no automatic backup here.');
  const got = await openAny(there.key.key, secret);
  const k = await box.backupKeyFor(got.doc.backupKey);
  const items = [];
  let lost = 0;
  for (const e of (await api('/api/backup/active')).entries) {
    try { items.push(await box.openEntry(e, k, e.id)); } catch { lost++; }
  }
  if (!items.length && lost) throw new box.BadVault('The backup copies could not be read.');
  const fresh = { items, settings: { ...DEFAULT_SETTINGS }, backupKey: got.doc.backupKey };
  if (got.doc.recovery) fresh.recovery = got.doc.recovery;
  if (damaged) await api('/api/vault/set-aside', {});
  etag = await push(await box.seal(fresh, got.keys), null, got.keys.writeKey);
  keys = got.keys; doc = fresh;
  backupSoon();
  return { items: items.length, lost };
}
