// randomness
// plain modulo is slightly biased, so throw away anything over the limit
export function randomInt(max) {
  const limit = Math.floor(2 ** 32 / max) * max;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % max;
}
const pick = (list) => list[randomInt(list.length)];
export const newId = () => crypto.randomUUID();

const SETS = {
  lower: 'abcdefghijkmnopqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  digits: '23456789',
  symbols: '!@#$%^&*-_=+?.',
};

export const GEN_DEFAULTS = { mode: 'random', length: 20, words: 5, upper: true, digits: true, symbols: true };

export function generate(opts, wordlist) {
  const o = { ...GEN_DEFAULTS, ...opts };
  if (o.mode === 'words') return Array.from({ length: o.words }, () => pick(wordlist)).join('-');
  const sets = [SETS.lower, o.upper && SETS.upper, o.digits && SETS.digits, o.symbols && SETS.symbols].filter(Boolean);
  const all = sets.join('');
  // keep going until every set is in there
  for (;;) {
    const s = Array.from({ length: o.length }, () => pick(all)).join('');
    if (sets.every((set) => [...set].some((c) => s.includes(c)))) return s;
  }
}

// one-time codes (RFC 6238)
export function parseTotp(input) {
  let secret = String(input || '').trim();
  let digits = 6, period = 30, algorithm = 'SHA-1';
  if (/^otpauth:/i.test(secret)) {
    let q;
    try { q = new URL(secret).searchParams; } catch { throw new Error('That is not a valid setup key.'); }
    secret = q.get('secret') || '';
    digits = Number(q.get('digits')) || 6;
    period = Number(q.get('period')) || 30;
    algorithm = { SHA256: 'SHA-256', SHA512: 'SHA-512' }[(q.get('algorithm') || '').toUpperCase()] || 'SHA-1';
  }
  secret = secret.replace(/[\s=-]/g, '').toUpperCase();
  if (!secret || /[^A-Z2-7]/.test(secret) || digits < 6 || digits > 8 || period < 1) throw new Error('That is not a valid setup key.');
  const bytes = [];
  let bits = 0, value = 0;
  for (const c of secret) {
    value = (value << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c);
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; value &= (1 << bits) - 1; }
  }
  if (!bytes.length) throw new Error('That is not a valid setup key.');
  return { key: new Uint8Array(bytes), digits, period, algorithm };
}

export async function totp(input, now = Date.now()) {
  const { key, digits, period, algorithm } = parseTotp(input);
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(Math.floor(now / 1000 / period)));
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: algorithm }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, counter.buffer));
  const at = mac[mac.length - 1] & 15;
  const n = (((mac[at] & 127) << 24) | (mac[at + 1] << 16) | (mac[at + 2] << 8) | mac[at + 3]) % 10 ** digits;
  return { code: String(n).padStart(digits, '0'), left: period - (Math.floor(now / 1000) % period), period };
}

// CSV
export function parseCsv(text, comma = ',') {
  const rows = [];
  let row = [], cell = '', quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === comma) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x !== ''));
}

// chrome, safari, firefox, edge, 1password, bitwarden, lastpass, dashlane, keepassxc, proton pass, nordpass
const COLUMNS = {
  title: ['name', 'title'],
  url: ['url', 'website', 'login_uri', 'urls'],
  username: ['username', 'login_username', 'user', 'email'],
  password: ['password', 'login_password'],
  notes: ['notes', 'note', 'extra'],
  totp: ['otpauth', 'totp', 'login_totp', 'otpsecret', 'otp', 'one-time password'],
  more: ['fields'], // bitwarden's custom fields, kept with the notes
};

export function importCsv(text, now = Date.now()) {
  // spreadsheets in a lot of Europe save "CSV" with semicolons
  const first = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0];
  const [head, ...rows] = parseCsv(text, !first.includes(',') && first.includes(';') ? ';' : ',');
  if (!head) throw new Error('That file is empty.');
  const names = head.map((x) => x.trim().toLowerCase());
  // every column that could hold it, because some apps have both "username" and "email" and only fill one
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([k, v]) => [k, v.map((n) => names.indexOf(n)).filter((i) => i >= 0)]));
  if (!at.password.length) throw new Error('No password column found. Export as CSV from your browser or old password manager.');
  const get = (r, k) => (at[k].map((i) => r[i] || '').find((x) => x.trim()) || '').trim();
  const raw = (r, k) => at[k].map((i) => r[i] || '').find((x) => x !== '') || ''; // passwords are kept exactly, spaces and all
  return rows.map((r) => {
    let url = get(r, 'url').split(/\n|,(?=\s*[a-z][a-z0-9+.-]*:)/i)[0].trim();
    if (url === 'http://sn') url = ''; // lastpass puts this on its secure notes
    const password = raw(r, 'password');
    return {
      id: newId(), type: password || get(r, 'username') ? 'login' : 'note',
      title: get(r, 'title') || hostOf(url) || 'Untitled', url, username: get(r, 'username'), password,
      totp: get(r, 'totp'), notes: [get(r, 'notes'), get(r, 'more')].filter(Boolean).join('\n'), createdAt: now, updatedAt: now, passwordAt: now,
    };
  }).filter((i) => i.password || i.username || i.notes || i.url);
}

export function exportCsv(items) {
  // don't escape =, + or @ here, it would change people's passwords
  const q = (s) => `"${String(s ?? '').replaceAll('"', '""')}"`;
  const rows = items.filter((i) => i.type !== 'card').map((i) => [i.title, i.url, i.username, i.password, i.notes, i.totp].map(q).join(','));
  return ['name,url,username,password,notes,totp', ...rows].join('\r\n') + '\r\n';
}

export function hostOf(url) {
  if (!url) return '';
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, ''); } catch { return ''; }
}

// http(s) only
export function safeUrl(url) {
  if (!url) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`);
    return /^https?:$/.test(u.protocol) ? u.href : null;
  } catch { return null; }
}

// merging
// newest edit wins. deleted items leave a marker so another window can't bring them back
// Two windows have to pick the same winner, so a tie can't just go to "mine".
function newer(a, b) {
  const [x, y] = [a.updatedAt || 0, b.updatedAt || 0];
  if (x !== y) return x > y ? a : b;
  if (Boolean(a.purged) !== Boolean(b.purged)) return a.purged ? a : b;
  return JSON.stringify(a) < JSON.stringify(b) ? b : a;
}
export function merge(a, b) {
  const byId = new Map(a.items.map((i) => [i.id, i]));
  for (const theirs of b.items) {
    const mine = byId.get(theirs.id);
    if (!mine) { byId.set(theirs.id, theirs); continue; }
    const win = newer(mine, theirs);
    const usedAt = Math.max(mine.usedAt || 0, theirs.usedAt || 0);
    byId.set(theirs.id, win.purged || !usedAt ? win : { ...win, usedAt });
  }
  const settings = !b.settings ? a.settings : !a.settings ? b.settings : newer(a.settings, b.settings);
  return { ...a, items: [...byId.values()], settings };
}

// health
const YEAR = 365 * 864e5;
export function health(items, strength, now = Date.now()) {
  const logins = items.filter((i) => i.type === 'login' && i.password);
  const uses = new Map();
  for (const i of logins) uses.set(i.password, (uses.get(i.password) || 0) + 1);
  return {
    checked: logins.length,
    weak: logins.filter((i) => strength(i.password) < 3),
    reused: logins.filter((i) => uses.get(i.password) > 1).sort((a, b) => (a.password < b.password ? -1 : a.password > b.password ? 1 : 0)),
    old: logins.filter((i) => now - (i.passwordAt || i.createdAt) > YEAR),
  };
}
