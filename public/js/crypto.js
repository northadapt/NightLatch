// All encryption happens here, in the page. The server never sees a key.
//
// A random vault key encrypts everything (AES-256-GCM). That key is stored twice, locked with
// scrypt(master password) and scrypt(recovery phrase). Changing either one makes a new vault key.
import { scrypt } from '../vendor/noble/scrypt.js';

const FORMAT = 'nightlatch-vault';
const VERSION = 2;
export const KDF = { name: 'scrypt', N: 2 ** 17, r: 8, p: 1 };

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toB64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(s) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s);
  const raw = atob(s), out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

export class WrongPassword extends Error {}
export class BadVault extends Error {}

export const newKdf = () => ({ ...KDF, salt: toB64(random(32)) });

const text = (...all) => all.every((x) => typeof x === 'string' && x.length > 0);
// don't trust the scrypt settings in the file: too low is weak, too high hangs the tab
const goodKdf = (k) => k?.name === 'scrypt'
  && Number.isInteger(k.N) && k.N >= 2 ** 14 && k.N <= 2 ** 20 && (k.N & (k.N - 1)) === 0
  && k.r === 8 && Number.isInteger(k.p) && k.p >= 1 && k.p <= 4 && text(k.salt);
const goodSlot = (s) => goodKdf(s?.kdf) && text(s.iv, s.ct);

export function checkEnvelope(e) {
  const ok = e && e.format === FORMAT && text(e.iv, e.ct, e.writeTag)
    && (e.v === 1 ? goodKdf(e.kdf) : e.v === VERSION && goodSlot(e.slots?.password) && (e.slots.recovery === undefined || goodSlot(e.slots.recovery)));
  if (!ok) throw new BadVault('This is not a NightLatch vault file.');
  return e;
}

// slow on purpose, run it in the worker
export function stretch(secret, kdf) {
  return scrypt(enc.encode(secret.normalize('NFKC')), fromB64(kdf.salt), {
    N: kdf.N, r: kdf.r, p: kdf.p, dkLen: 64, maxmem: 2 ** 31,
  });
}

const aesKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
async function encrypt(key, bytes, about) {
  const iv = random(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(about) }, key, bytes);
  return { iv: toB64(iv), ct: toB64(new Uint8Array(ct)) };
}
async function decrypt(key, { iv, ct }, about) {
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv), additionalData: enc.encode(about) }, key, fromB64(ct)));
  } catch { throw new WrongPassword('That password did not open the vault.'); }
}

const list = (k) => [k.name, k.N, k.r, k.p, k.salt];
const slotLabel = (name, kdf) => JSON.stringify([FORMAT, VERSION, name, ...list(kdf)]);
// goes in as additional data, so the header and slots can't be edited
function header(e) {
  if (e.v === 1) return JSON.stringify([FORMAT, 1, ...list(e.kdf), e.writeTag]);
  const s = (x) => (x ? [...list(x.kdf), x.iv, x.ct] : null);
  return JSON.stringify([FORMAT, VERSION, e.writeTag, s(e.slots.password), s(e.slots.recovery)]);
}

async function keysFrom(raw, slots) {
  const write = raw.slice(32, 64);
  const keys = {
    aes: await aesKey(raw.slice(0, 32)), slots, writeKey: toB64(write),
    writeTag: toB64(new Uint8Array(await crypto.subtle.digest('SHA-256', write))),
  };
  raw.fill(0);
  return keys;
}

// password and recovery are { raw, kdf }
export async function newKeys({ password, recovery }) {
  const vaultKey = random(64);
  const lock = async (name, s) => ({ kdf: s.kdf, ...(await encrypt(await aesKey(s.raw), vaultKey, slotLabel(name, s.kdf))) });
  const slots = { password: await lock('password', password) };
  if (recovery) slots.recovery = await lock('recovery', recovery);
  return keysFrom(vaultKey, slots);
}

export async function openSlot(envelope, name, stretched) {
  if (envelope.v === 1) return { ...(await keysFrom(stretched, null)), old: true }; // v1 had no slots
  const slot = envelope.slots[name];
  return keysFrom(await decrypt(await aesKey(stretched.slice(0, 32)), slot, slotLabel(name, slot.kdf)), envelope.slots);
}
export const kdfOf = (envelope, name) => (envelope.v === 1 ? envelope.kdf : envelope.slots[name].kdf);

export async function seal(doc, keys) {
  const out = { format: FORMAT, v: VERSION, writeTag: keys.writeTag, slots: keys.slots };
  return { ...out, ...(await encrypt(keys.aes, enc.encode(JSON.stringify(doc)), header(out))) };
}
export async function open(envelope, keys) {
  checkEnvelope(envelope);
  let bytes;
  // the slot already opened, so the password was right. if this part fails the file itself is bad
  try { bytes = await decrypt(keys.aes, envelope, header(envelope)); } catch (e) {
    if (envelope.v === 1) throw e; // v1 had no slots, so this was the password check
    throw new BadVault('Your password is right, but the vault file is damaged.');
  }
  return JSON.parse(dec.decode(bytes));
}

// attachments: each file gets its own key, which is kept inside the vault
export async function sealFile(bytes, id) {
  const raw = random(32);
  const iv = random(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(id) }, await aesKey(raw), bytes);
  const data = new Uint8Array(12 + ct.byteLength);
  data.set(iv);
  data.set(new Uint8Array(ct), 12);
  return { key: toB64(raw), data };
}
export async function openFile(data, key, id) {
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12), additionalData: enc.encode(id) }, await aesKey(fromB64(key)), data.slice(12)));
  } catch { throw new Error('That file is damaged.'); }
}

// Automatic backup. Every item is sealed on its own with one backup key. That key lives in the vault,
// and a copy sits beside the backup, locked the same way the vault is. So the backup opens with the
// master password or the recovery phrase even if the vault file is gone.
const BACKUP = 'nightlatch-backup';
export const newBackupKey = () => toB64(random(32));
export const backupKeyFor = (b64) => aesKey(fromB64(b64));
// says which vault a backup belongs to, without giving anything away
export const backupId = async (b64) => toB64(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${BACKUP}:${b64}`))));
export const sealEntry = (item, key) => encrypt(key, enc.encode(JSON.stringify(item)), `${BACKUP}:${item.id}`);
export async function openEntry(entry, key, id) {
  try { return JSON.parse(dec.decode(await decrypt(key, entry, `${BACKUP}:${id}`))); } catch { throw new BadVault('That backup copy is damaged.'); }
}
export async function sealBackupKey(doc, keys) {
  return { format: BACKUP, v: 1, id: await backupId(doc.backupKey), key: await seal({ backupKey: doc.backupKey, recovery: doc.recovery }, keys) };
}

// recovery phrase
export const PHRASE_WORDS = 8; // about 103 bits
export const phraseList = (words) => words.filter((w) => /^[a-z]+$/.test(w));
export const splitPhrase = (s) => s.toLowerCase().match(/[a-z]+/g) || [];
export const looksLikePhrase = (s) => splitPhrase(s).length === PHRASE_WORDS;
export const cleanPhrase = (s) => splitPhrase(s).join(' ');
