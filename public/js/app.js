import { h, icon, toast, growFrom, hurry, morph, navIcon } from './ui.js';
import * as t from './tools.js';
import * as v from './store.js';
import { PHRASE_WORDS, cleanPhrase, looksLikePhrase, phraseList, splitPhrase } from './crypto.js';

const { store } = v;
const app = document.getElementById('app');
const root = document.documentElement;
const inMac = Boolean(window.macApp);

const COLOURS = ['#e0322b', '#f0641a', '#f4b400', '#17924c', '#00918f', '#1a63e8', '#5a3af0', '#b52fc9', '#e63f7f', '#55606b'];
const DARK_TEXT = new Set(['#f4b400', '#f0641a']);
const TYPES = { login: 'Login', card: 'Card', note: 'Note' };

const state = { project: {}, update: null, view: 'home', tab: 'security', query: '', status: null, gen: { ...t.GEN_DEFAULTS } };
let words = null;
const loadWords = async () => (words ??= await (await fetch('/vendor/words.json')).json());

// strength
const score = (pw) => (pw ? window.zxcvbn(pw.slice(0, 72)).score : 0);
const scores = new Map();
function strength(pw) {
  if (!scores.has(pw)) scores.set(pw, score(pw));
  return scores.get(pw);
}
// Checking hundreds of passwords takes a while, so do a few at a time.
// Until that's done the ones left count as fine.
const unchecked = () => store.live().filter((i) => i.type === 'login' && i.password && !scores.has(i.password));
let checking = false;
const risky = (bad) => [...new Set([...bad.weak, ...bad.reused])].map((i) => i.id).sort().join();
async function checkAll() {
  if (checking) return;
  checking = true;
  const before = risky(t.health(store.live(), (pw) => scores.get(pw) ?? 4));
  for (let left = unchecked(); left.length; left = unchecked()) {
    while (left.length) {
      const stop = performance.now() + 8;
      while (left.length && performance.now() < stop) strength(left.pop().password);
      await new Promise((r) => setTimeout(r, 8));
    }
  }
  checking = false;
  // only redraw the page if it would look different, or it jumps under your hands for nothing
  const changed = before !== risky(t.health(store.live(), strength));
  if (changed && main.dataset.view === 'home' && !document.querySelector('dialog[open]')) render(); else drawNav(main.dataset.view);
}
function healthNow() {
  if (unchecked().length > 5) { setTimeout(checkAll, 600); return t.health(store.live(), (pw) => scores.get(pw) ?? 4); }
  return t.health(store.live(), strength);
}
const STRENGTH = ['Very easy to guess', 'Easy to guess', 'Could be stronger', 'Strong', 'Very strong'];
function meter() {
  const bar = h('div', { class: 'meter', 'data-score': '0' }, h('i'), h('i'), h('i'), h('i'));
  const text = h('span', {}, '');
  const el = h('div', { class: 'meter-row' }, bar, text);
  el.update = (pw) => {
    const s = score(pw);
    bar.dataset.score = pw ? Math.max(1, s) : 0;
    text.textContent = pw ? STRENGTH[s] : '';
  };
  return el;
}

// theme
// clicks hit <html> while a view transition is running, so catch the ones over the button
addEventListener('click', (e) => {
  if (!wanted || e.target !== root) return;
  const b = [...document.querySelectorAll('button.theme')].find((x) => {
    const r = x.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  });
  if (b) switchTheme(b);
});

const themeLabel = () => `Switch to ${root.dataset.theme === 'dark' ? 'light' : 'dark'} mode`;
let wanted = null;
async function switchTheme(button) {
  const flip = (name) => (name === 'dark' ? 'light' : 'dark');
  if (wanted) { wanted = flip(wanted); hurry(); return; }
  wanted = flip(root.dataset.theme);
  while (wanted !== root.dataset.theme) {
    await growFrom(button, () => {
      root.dataset.theme = flip(root.dataset.theme);
      window.macApp?.setTheme(root.dataset.theme);
      try { localStorage.setItem('theme', root.dataset.theme); } catch {}
      document.querySelectorAll('button.theme').forEach((x) => { x.setAttribute('aria-label', themeLabel()); x.title = themeLabel(); });
    });
  }
  wanted = null;
}
function themeButton() {
  const b = h('button', { class: 'theme', 'aria-label': themeLabel(), title: themeLabel(), onclick: () => switchTheme(b) }, h('span', { class: 'orb' }));
  return b;
}

// clipboard
let clearAt = null, clearTimer;
async function copy(text, what, keep) {
  const seconds = keep ?? (store.unlocked ? store.settings.clipboard : 30);
  try {
    if (inMac) await v.api('/api/clipboard', { text, seconds });
    else {
      await navigator.clipboard.writeText(text);
      clearAt = seconds ? Date.now() + seconds * 1000 : null;
      clearTimeout(clearTimer);
      if (seconds) clearTimer = setTimeout(clearClipboard, seconds * 1000 + 50);
    }
    toast(seconds ? `${what} copied. Clears in ${seconds} seconds.` : `${what} copied.`);
  } catch { toast('Could not copy. Show it and copy by hand.'); }
}
// a tab can only write to the clipboard while it has focus
async function clearClipboard() {
  if (!clearAt || Date.now() < clearAt || !document.hasFocus()) return;
  clearAt = null;
  await navigator.clipboard.writeText('').catch(() => {});
}
addEventListener('focus', () => clearClipboard());
function copyFrom(item, field, what) {
  copy(item[field], what);
  v.touch(item.id).catch(saveFailed);
}
async function copyCode(item) {
  try { copy((await t.totp(item.totp)).code, 'Code'); } catch (e) { toast(e.message); }
}

function saveFailed(e) {
  if (e instanceof v.PasswordChanged) { toast(e.message); setTimeout(() => lock(true), 1800); return; }
  toast(`Not saved. ${e.message}`, { label: 'Try again', run: () => v.save().then(() => toast('Saved'), saveFailed) });
}

// covers
const hash = (s) => [...s].reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 7);
const colourOf = (i) => (COLOURS.includes(i.colour) ? i.colour : COLOURS[hash((i.title || '').toLowerCase()) % COLOURS.length]);
const letterOf = (i) => ([...(i.title || '').trim()][0] || '?').toUpperCase();

function cover(item, cls, ...inside) {
  const c = colourOf(item);
  return h('div', {
    class: `cover pose-${hash(item.title || '') % 4} ${DARK_TEXT.has(c) ? 'on-light' : ''} ${cls}`,
    vars: { '--c': c },
  }, h('span', { class: 'glyph', 'aria-hidden': 'true' }, letterOf(item)), ...inside);
}
const subtitle = (i) => (i.type === 'login' ? i.username || t.hostOf(i.url) : i.type === 'card' ? (i.number ? `Ends in ${i.number.replace(/\D/g, '').slice(-4)}` : 'Card') : 'Note');
const mainSecret = (i) => (i.type === 'login' ? ['password', 'Password'] : i.type === 'card' ? ['number', 'Card number'] : ['notes', 'Note']);

function tile(item) {
  const [field, what] = mainSecret(item);
  const el = h('div', { class: 'tile' },
    h('button', { class: 'tile-open', 'data-id': item.id, onclick: () => openItem(item.id, el.querySelector('.cover')) },
      cover(item, 'cover-tile', h('strong', {}, item.title))),
    h('div', { class: 'tile-foot' },
      h('span', {}, subtitle(item)),
      item[field] && h('button', { class: 'icon-btn small', 'aria-label': `Copy ${what.toLowerCase()} for ${item.title}`, title: `Copy ${what.toLowerCase()}`, onclick: () => copyFrom(item, field, what) }, icon('copy'))));
  return el;
}

function row(item, extra) {
  const [field, what] = mainSecret(item);
  const el = h('li', { class: 'row' },
    h('button', { class: 'row-open', 'data-id': item.id, onclick: () => openItem(item.id, el.querySelector('.cover')) },
      cover(item, 'cover-chip'),
      h('span', { class: 'row-text' }, h('strong', {}, item.title), h('span', {}, extra || subtitle(item)))),
    item.pinned && h('span', { class: 'pinned', title: 'Pinned' }, icon('pin')),
    item.type === 'login' && item.username && h('button', { class: 'btn quiet hide-narrow', onclick: () => copyFrom(item, 'username', 'Username') }, 'Copy username'),
    item[field] && h('button', { class: 'btn quiet', onclick: () => copyFrom(item, field, what) }, `Copy ${what.toLowerCase()}`));
  return el;
}

// views
const { compare } = new Intl.Collator(undefined, { sensitivity: 'base' });
const byName = (a, b) => compare(a.title, b.title);
const byUse = (a, b) => (b.usedAt || b.createdAt) - (a.usedAt || a.createdAt);

function find(query) {
  const q = query.trim().toLowerCase().split(/\s+/);
  return store.live().filter((i) => {
    const hay = [i.title, i.username, i.url, i.holder, i.notes, TYPES[i.type], ...(i.files || []).map((f) => f.name)].join(' ').toLowerCase();
    return q.every((w) => hay.includes(w));
  }).sort((a, b) => b.title.toLowerCase().startsWith(q[0]) - a.title.toLowerCase().startsWith(q[0]) || byUse(a, b));
}

function shelf(title, items, more) {
  if (!items.length) return null;
  return h('section', { class: 'shelf' },
    h('header', {}, h('h2', {}, title), more && h('button', { class: 'link', onclick: () => go(more) }, 'Show all')),
    h('div', { class: 'shelf-track' }, items.map(tile)));
}

function empty(title, text, ...actions) {
  return h('div', { class: 'empty' }, h('h1', {}, title), h('p', {}, text), h('div', { class: 'actions' }, actions));
}

const views = {
  home() {
    const items = store.live();
    if (!items.length) {
      return empty('Nothing in here yet', 'Add your first login, or bring everything over from your browser or old password manager.',
        h('button', { class: 'btn solid', onclick: () => editItem() }, 'Add a login'),
        h('button', { class: 'btn', onclick: () => openSettings('move') }, 'Import passwords'));
    }
    const recent = [...items].sort(byUse);
    const top = recent[0];
    const [field, what] = mainSecret(top);
    const billboard = cover(top, 'billboard',
      h('div', { class: 'billboard-text' },
        h('h1', { vars: { '--len': Math.max(5, [...top.title].length) } }, top.title),
        h('p', {}, subtitle(top)),
        h('div', { class: 'actions' },
          top[field] && h('button', { class: 'btn on-cover', onclick: () => copyFrom(top, field, what) }, icon('copy'), `Copy ${what.toLowerCase()}`),
          h('button', { class: 'btn on-cover-quiet', onclick: () => openItem(top.id, billboard) }, 'Open'))));
    const bad = healthNow();
    const fix = [...new Set([...bad.weak, ...bad.reused])];
    return [
      state.update?.newer && updateNotice(),
      !v.hasRecovery() && recoveryNotice(),
      billboard,
      shelf('Pinned', items.filter((i) => i.pinned).sort(byName)),
      shelf('Recently used', recent.slice(1, 13)),
      shelf('Passwords to change', fix.slice(0, 12), 'health'),
      shelf('Cards', items.filter((i) => i.type === 'card').sort(byName).slice(0, 12), 'card'),
      shelf('Notes', items.filter((i) => i.type === 'note').sort(byName).slice(0, 12), 'note'),
    ];
  },
  login: () => list('login', 'Logins'),
  card: () => list('card', 'Cards'),
  note: () => list('note', 'Notes'),
  search() {
    const hits = find(state.query);
    if (!hits.length) return empty('No matches', `Nothing in your vault matches “${state.query.trim()}”.`);
    return [h('h1', { class: 'page-title' }, hits.length === 1 ? '1 match' : `${hits.length} matches`), h('ul', { class: 'rows' }, hits.map((i) => row(i)))];
  },
  health() {
    const r = t.health(store.live(), strength);
    if (!r.checked) return empty('No passwords to check', 'Once you add logins, weak and reused passwords show up here.');
    const n = new Set([...r.weak, ...r.reused, ...r.old]).size;
    const group = (title, text, items, extra) => items.length > 0 && h('section', { class: 'group' }, h('h2', {}, title), h('p', { class: 'lede' }, text), h('ul', { class: 'rows' }, items.map((i) => row(i, extra?.(i)))));
    const same = new Map();
    for (const i of r.reused) same.set(i.password, [...(same.get(i.password) || []), i]);
    const twins = (i) => {
      const others = same.get(i.password).filter((x) => x.id !== i.id).map((x) => x.title);
      return `Same as ${others.slice(0, 3).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''}`;
    };
    return [
      h('h1', { class: 'page-title' }, n ? `${n} of ${r.checked} passwords need a look` : `All ${r.checked} passwords look good`),
      h('p', { class: 'lede' }, 'Checked on this Mac. Nothing is sent anywhere.'),
      group('Reused', 'If one of these sites leaks, the others open with the same password.', r.reused, twins),
      group('Weak', 'Short or common enough to guess.', r.weak, (i) => STRENGTH[strength(i.password)]),
      group('Over a year old', 'Fine if they are strong and only used once.', r.old),
    ];
  },
  generator() {
    return [h('h1', { class: 'page-title' }, 'Generator'), generatorPanel()];
  },
  trash() {
    const items = store.trashed().sort((a, b) => b.trashedAt - a.trashedAt);
    loadGone();
    if (!items.length && !gone?.length) return empty('Trash is empty', 'Deleted items wait here until you remove them for good.');
    return [
      h('header', { class: 'page-head' }, h('h1', { class: 'page-title' }, 'Trash'),
        items.length > 0 && h('button', { class: 'btn', onclick: async () => {
          if (await confirmBox(items.length === 1 ? 'Delete 1 item for good?' : `Delete ${items.length} items for good?`, STAYS, 'Delete for good')) {
            v.purge(items.map((i) => i.id)).then(() => toast('Trash emptied'), saveFailed); render();
          }
        } }, 'Empty trash')),
      !items.length && h('p', { class: 'lede' }, 'Nothing waiting here.'),
      h('ul', { class: 'rows' }, items.map((i) => h('li', { class: 'row' },
        h('div', { class: 'row-open' }, cover(i, 'cover-chip'), h('span', { class: 'row-text' }, h('strong', {}, i.title), h('span', {}, subtitle(i)))),
        h('button', { class: 'btn quiet', onclick: () => { restore(i.id); toast(`${i.title} restored`); } }, 'Restore'),
        h('button', { class: 'btn quiet', onclick: async () => {
          if (await confirmBox(`Delete ${i.title} for good?`, STAYS, 'Delete for good')) { v.purge([i.id]).catch(saveFailed); render(); }
        } }, 'Delete for good')))),
      goneSection(),
    ];
  },
  settings: settingsView,
  donate: donateView,
};

// deleted for good, but still in the backup
const STAYS = 'It leaves your vault. A copy stays in your backup, listed under the trash, until you remove it from there.';
let gone = null;
async function loadGone() {
  try {
    const list = await v.deleted();
    const changed = !gone || gone.map((d) => d.item.id).join() !== list.map((d) => d.item.id).join();
    gone = list;
    if (changed && main?.dataset.view === 'trash' && !document.querySelector('dialog[open]')) render();
  } catch {}
}
function goneSection() {
  if (!gone?.length) return null;
  const size = gone.reduce((n, d) => n + (d.size || 0) + (d.item.files || []).reduce((m, f) => m + f.size, 0), 0);
  const failed = (e) => toast(e.message);
  return h('section', { class: 'group gone' },
    h('header', { class: 'page-head' }, h('h2', {}, 'Deleted for good'),
      h('button', { class: 'btn', onclick: async () => {
        const text = 'After this they cannot be brought back. Everything still in your vault stays backed up.';
        if (await confirmBox(gone.length === 1 ? 'Remove it from the backup?' : `Remove all ${gone.length} from the backup?`, text, 'Clear')) v.forget('all').then(() => { toast('Backup cleared'); loadGone(); }, failed);
      } }, 'Clear all')),
    h('p', { class: 'lede' }, `Not in your vault any more, but your backup still has ${gone.length === 1 ? 'it' : 'them'}. Taking up ${sizeOf(size)}.`),
    h('ul', { class: 'rows' }, gone.map(({ item, at }) => h('li', { class: 'row' },
      h('div', { class: 'row-open' }, cover(item, 'cover-chip'), h('span', { class: 'row-text' }, h('strong', {}, item.title), h('span', {}, `${TYPES[item.type] || 'Item'}, deleted ${new Date(at).toLocaleDateString()}`))),
      h('button', { class: 'btn quiet', onclick: () => v.bringBack(item.id).then(() => { toast(`${item.title} is back`); render(); loadGone(); }, failed) }, 'Bring back'),
      h('button', { class: 'btn quiet', onclick: async () => {
        if (await confirmBox(`Remove ${item.title} from the backup?`, 'After this it cannot be brought back.', 'Remove')) v.forget([item.id]).then(() => loadGone(), failed);
      } }, 'Remove')))));
}

function list(type, title) {
  const items = store.live().filter((i) => i.type === type).sort(byName);
  const one = TYPES[type].toLowerCase();
  const add = (cls) => h('button', { class: `btn ${cls}`, onclick: () => editItem(null, type) }, `Add a ${one}`);
  if (!items.length) return empty(`No ${title.toLowerCase()} yet`, { login: 'Usernames, passwords and one-time codes for your accounts.', card: 'Bank and store cards, ready to copy at checkout.', note: 'Recovery codes, licence keys, door codes. Anything private.' }[type], add('solid'));
  return [h('header', { class: 'page-head' }, h('h1', { class: 'page-title' }, title), add('')), h('ul', { class: 'rows' }, items.map((i) => row(i)))];
}

// generator
function generatorPanel(onUse) {
  const g = state.gen;
  let value = '';
  const out = h('output', { class: 'gen-out', 'aria-live': 'polite' });
  const bar = meter();
  const controls = h('div', { class: 'gen-controls' });

  async function roll() {
    value = t.generate(g, g.mode === 'words' ? await loadWords() : null);
    out.replaceChildren(...paint(value));
    bar.update(value);
  }
  const range = (label, key, min, max) => {
    const n = h('b', {}, String(g[key]));
    return h('label', { class: 'range' }, h('span', {}, label, n), h('input', { type: 'range', min: String(min), max: String(max), value: String(g[key]), oninput: (e) => { g[key] = Number(e.target.value); n.textContent = e.target.value; roll(); } }));
  };
  const check = (label, key) => h('label', { class: 'switch' }, h('span', {}, label), h('input', { type: 'checkbox', role: 'switch', checked: g[key], onchange: (e) => { g[key] = e.target.checked; roll(); } }));
  function draw() {
    controls.replaceChildren(
      segmented('Kind', [['random', 'Random'], ['words', 'Words']], g.mode, (m) => { g.mode = m; draw(); roll(); }),
      ...(g.mode === 'words' ? [range('Words', 'words', 4, 10)] : [range('Length', 'length', 8, 64), check('Capital letters', 'upper'), check('Numbers', 'digits'), check('Symbols', 'symbols')]));
  }
  draw(); roll();
  return h('div', { class: 'gen' }, out, bar,
    h('div', { class: 'actions' },
      onUse ? h('button', { type: 'button', class: 'btn solid', onclick: () => onUse(value) }, 'Use this password')
        : h('button', { type: 'button', class: 'btn solid', onclick: () => copy(value, 'Password') }, icon('copy'), 'Copy'),
      h('button', { type: 'button', class: 'btn', onclick: roll }, icon('refresh'), 'New one')),
    controls);
}
// colour digits and symbols so 1/l and 0/O are easy to tell apart
const paint = (s) => (s.match(/\d+|[A-Za-z]+|[^A-Za-z\d]+/g) || []).map((p) => h('span', { class: /\d/.test(p) ? 'd' : /[A-Za-z]/.test(p) ? '' : 's' }, p));

function segmented(label, options, value, onpick) {
  return h('div', { class: 'segmented', role: 'group', 'aria-label': label }, options.map(([id, text]) => h('button', { type: 'button', 'aria-pressed': String(id === value), onclick: () => onpick(id) }, text)));
}

// settings
const labels = (label, help) => h('span', {}, h('strong', {}, label), help && h('small', {}, help));
const act = (label, help, button, run) => h('div', { class: 'setting' }, labels(label, help), h('button', { class: 'btn', onclick: run }, button));
const flip = (label, help, on, change) => h('label', { class: 'setting' }, labels(label, help), h('input', { type: 'checkbox', role: 'switch', checked: Boolean(on), onchange: change }));
const place = (label, folder) => h('div', { class: 'setting' }, h('span', {}, h('strong', {}, label), h('small', { class: 'path' }, folder)));
const part = (title, rows, note) => h('section', { class: 'group set', 'aria-label': title }, h('div', { class: 'panel' }, rows), note && h('p', { class: 'note' }, note));
const openSettings = (tab) => { state.tab = tab; go('settings'); };

function settingsView() {
  const s = store.settings;
  const choose = (label, help, key, options) => h('label', { class: 'setting' }, labels(label, help),
    h('select', { onchange: (e) => { v.setSettings({ [key]: Number(e.target.value) }).catch(saveFailed); watchIdle(); } }, options.map(([n, text]) => h('option', { value: String(n), selected: s[key] === n }, text))));
  const st = state.status || {};
  // one tab at a time, so there is never more than a handful of rows to read
  const tabs = [['security', 'Security'], st.app && ['mac', 'Mac'], ['backup', 'Backup'], ['move', 'Import and export'], ['about', 'About']].filter(Boolean);
  if (!tabs.some(([id]) => id === state.tab)) state.tab = 'security';
  const page = {
    security: () => part('Security', [
      choose('Lock after', 'Time without a click or key press', 'autoLock', [[1, '1 minute'], [5, '5 minutes'], [15, '15 minutes'], [60, '1 hour']]),
      choose('Clear copied passwords after', inMac ? 'Only if it is still on the clipboard' : 'Happens once this tab is in front', 'clipboard', [[10, '10 seconds'], [30, '30 seconds'], [90, '90 seconds'], [0, 'Never']]),
      act('Master password', 'Older backups still open with the old one', 'Change', changePasswordBox),
      v.hasRecovery()
        ? act('Recovery phrase', 'On. It resets a forgotten master password.', 'Replace', recoveryBox)
        : act('Recovery phrase', 'Off. A forgotten master password cannot be reset.', 'Set up', recoveryBox),
    ]),
    mac: () => macSection(st),
    backup: () => backupSection(st),
    move: () => part('Import and export', [
      act('Import', 'A CSV from another password manager, or a NightLatch backup', 'Choose file', importFile),
      act('Encrypted backup', 'Everything in one file. Opens with your master password.', 'Save backup', async () => download(`nightlatch-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await v.exportVault()), 'application/json')),
      act('Plain CSV', 'Not encrypted. Anyone who opens it can read every password.', 'Export', async () => {
        if (await confirmBox('Export without encryption?', 'The file will hold every password as plain text. Cards and attachments are left out. Delete it as soon as you are done.', 'Export CSV')) download('nightlatch-export.csv', t.exportCsv(store.live()), 'text/csv');
      }),
    ]),
    about: () => updateSection(),
  };
  const bar = h('div', { class: 'tabs' }, segmented('Settings', tabs, state.tab, (id) => { state.tab = id; render(); const on = document.querySelector('.tabs [aria-pressed="true"]'); on?.focus(); on?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }));
  // a backup that is not going through must not hide behind a tab
  v.backupInfo().then((b) => {
    if (!store.backupError && !b.copy?.error) return;
    const tab = bar.querySelectorAll('button')[tabs.findIndex(([id]) => id === 'backup')];
    tab.classList.add('alert'); tab.setAttribute('aria-label', 'Backup, needs a look');
  }, () => {});
  return [
    h('h1', { class: 'page-title' }, 'Settings'),
    bar,
    page[state.tab](),
  ];
}

const backupNote = 'Everything you save is copied to the backup straight away. It opens with your master password or recovery phrase, even if the vault is lost. Whole copies of the vault are kept too, for the last 14 days it changed and from before each update.';
function backupSection(st) {
  const home = () => st.file && place('Vault file', st.file);
  const box = part('Backup', [home()], backupNote);
  const draw = (b) => {
    const n = b.active.length, m = b.inactive.length;
    const pick = (change) => v.chooseCopy(change).then(draw, (e) => toast(e.message));
    box.querySelector('.panel').replaceChildren(...[
      h('div', { class: 'setting' }, labels(n === 1 ? '1 item backed up' : `${n} items backed up`,
        m ? `Plus ${m} you deleted for good. Clear those from the trash.` : 'Things you delete for good are kept until you clear them'),
        m > 0 && h('button', { class: 'btn', onclick: () => go('trash') }, 'Open trash')),
      store.backupError && h('p', { class: 'error', role: 'alert' }, `The last backup did not go through. ${store.backupError}`),
      place('Backup folder', b.folder),
      b.copy?.canPick && h('div', { class: 'setting' }, h('span', {}, h('strong', {}, 'Second copy'),
        b.copy.folder ? h('small', { class: 'path' }, b.copy.folder) : h('small', {}, 'Keep it on another drive or in iCloud Drive as well')),
        h('span', { class: 'pair' }, h('button', { class: 'btn', onclick: () => pick({ pick: true }) }, b.copy.folder ? 'Change' : 'Choose folder'),
          b.copy.folder && h('button', { class: 'btn', onclick: () => pick({ off: true }) }, 'Stop'))),
      b.copy?.folder && !b.copy.canPick && place('Second copy', b.copy.folder),
      b.copy?.error && h('p', { class: 'error', role: 'alert' }, b.copy.error),
      home(),
    ].filter(Boolean));
  };
  v.backupInfo().then(draw, () => {});
  return box;
}

function macSection(st) {
  const change = async (what) => {
    try { state.status = { ...state.status, ...(await v.api('/api/app', what)) }; } catch (e) { toast(e.message); }
    if (state.status.shortcutError) toast(state.status.shortcutError);
    render();
  };
  const web = async (e) => {
    try {
      const r = await v.api('/api/web', { on: e.target.checked });
      state.status = { ...st, web: r.web };
      if (r.error) toast(r.error);
      watchVault();
    } catch (err) { toast(err.message); }
    render();
  };
  return part('Mac', [
    h('label', { class: 'setting' }, labels('Quick search', 'Find and copy a login from anywhere'),
      h('select', { onchange: (e) => change({ shortcut: e.target.value }) }, st.shortcuts.map(([id, label]) => h('option', { value: id, selected: id === st.shortcut }, label)))),
    flip('Show in the menu bar', 'NightLatch keeps running when the window is closed', st.tray, (e) => change({ tray: e.target.checked })),
    flip('Browser version', 'Your vault at localhost:7337, on this Mac only', st.web, web),
    st.web && h('div', { class: 'setting' }, labels(st.web.replace(/^https?:\/\//, '').replace(/\/$/, ''), 'Opens in your usual browser'),
      h('a', { class: 'btn', href: st.web, target: '_blank', rel: 'noopener noreferrer' }, icon('out'), 'Open in browser')),
  ]);
}

// updates
const repoUrl = () => (/^[\w.-]+\/[\w.-]+$/.test(state.project.repo || '') ? `https://github.com/${state.project.repo}` : null);
const installCommand = () => `curl -fsSL ${repoUrl()}/releases/latest/download/install.sh | bash`;
let onUpdate = null;
const redraw = (...where) => { onUpdate?.(); if (main && where.includes(main.dataset.view) && !document.querySelector('dialog[open]')) render(); };

async function checkUpdate(quiet) {
  state.update = { ...state.update, phase: 'checking' };
  if (!quiet) redraw('settings');
  try { state.update = await v.api('/api/update/check', {}); } catch (e) { state.update = { phase: 'error', error: e.message }; }
  if (quiet && state.update.error) state.update = null;
  redraw('settings', 'home');
}
async function installUpdate() {
  if (main && (state.view !== 'settings' || state.tab !== 'about')) openSettings('about');
  const from = state.status.version;
  while (store.unsaved) await new Promise((r) => setTimeout(r, 50));
  try {
    state.update = await v.api('/api/update/install', {});
    for (;;) {
      redraw('settings');
      if (!['checking', 'downloading', 'installing', 'restarting'].includes(state.update.phase)) return;
      await new Promise((r) => setTimeout(r, 500));
      touched();
      if (state.update.phase === 'restarting') break;
      state.update = await v.api('/api/update');
    }
    // wait for the new version to come up
    for (let i = 0; i < 120; i++) {
      const now = await v.api('/api/status').catch(() => null);
      if (now && now.version !== from) { location.reload(); return; }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('The update is in, but NightLatch did not start again. Open it yourself.');
  } catch (e) { state.update = { ...state.update, phase: 'error', error: e.message }; redraw('settings'); }
}
function updateNotice() {
  return h('section', { class: 'notice' }, h('p', {}, h('strong', {}, `Version ${state.update.latest} is out.`), ' Your vault stays as it is.'), h('button', { class: 'btn solid', onclick: installUpdate }, 'Update and restart'));
}
function updateSection() {
  const u = state.update || { phase: 'idle' };
  const version = state.status?.version;
  const busy = { checking: 'Checking GitHub', downloading: `Downloading${u.percent ? ` ${u.percent}%` : ''}`, installing: 'Installing', restarting: 'Restarting' }[u.phase];
  const line = u.newer ? `Version ${u.latest} is out` : u.latest ? 'You have the newest version' : 'Asks GitHub if there is a newer one';
  return part('About', [
    h('div', { class: 'setting' }, h('span', {}, h('strong', {}, `Version ${version}`), h('small', { 'aria-live': 'polite' }, line)),
      busy ? h('button', { class: 'btn', disabled: true }, busy)
        : u.newer ? h('button', { class: 'btn solid', onclick: installUpdate }, 'Update and restart')
          : h('button', { class: 'btn', onclick: () => checkUpdate() }, 'Check now')),
    u.error && h('p', { class: 'error', role: 'alert' }, u.error),
    u.error?.includes('Terminal') && repoUrl() && h('div', { class: 'command' }, h('code', {}, installCommand()), h('button', { class: 'icon-btn', 'aria-label': 'Copy command', onclick: () => copy(installCommand(), 'Command', 0) }, icon('copy'))),
    u.newer && repoUrl() && h('p', {}, h('a', { class: 'link', href: `${repoUrl()}/releases`, target: '_blank', rel: 'noopener noreferrer' }, 'See what changed')),
    flip('Check for updates once a day', 'Nothing about you or your vault is sent', store.settings.dailyCheck, (e) => { v.setSettings({ dailyCheck: e.target.checked }).catch(saveFailed); if (e.target.checked) checkUpdate(); }),
    (hasDonate() || repoUrl()) && h('div', { class: 'setting' }, labels('NightLatch by North Adapt', 'Free, and anyone can read the code'),
      h('span', { class: 'pair' }, repoUrl() && h('a', { class: 'btn', href: repoUrl(), target: '_blank', rel: 'noopener noreferrer' }, icon('code'), 'GitHub'), hasDonate() && h('button', { class: 'btn', onclick: () => go('donate') }, icon('heart'), 'Donate'))),
  ]);
}
// update from the lock screen
function updateBox() {
  const body = h('div', { class: 'update-box' });
  const d = dialog('box', body);
  onUpdate = () => {
    const u = state.update || { phase: 'idle' };
    const busy = { checking: 'Checking GitHub', downloading: `Downloading${u.percent ? ` ${u.percent}%` : ''}`, installing: 'Installing', restarting: 'Restarting' }[u.phase];
    body.replaceChildren(
      h('h2', {}, u.newer ? `Version ${u.latest} is out` : u.latest && !u.error ? 'You have the newest version' : 'Updates'),
      h('p', { 'aria-live': 'polite' }, busy || `You have version ${state.status.version}.${u.newer ? ' Your vault stays as it is.' : ''}`),
      u.error ? h('p', { class: 'error', role: 'alert' }, u.error) : '',
      u.error?.includes('Terminal') ? h('p', { class: 'path' }, installCommand()) : '',
      h('div', { class: 'actions' }, u.newer && h('button', { class: 'btn solid', disabled: Boolean(busy), onclick: installUpdate }, busy || 'Update and restart'), h('button', { class: 'btn', onclick: () => d.close() }, 'Close')));
  };
  d.addEventListener('close', () => { onUpdate = null; });
  d.showModal();
  checkUpdate();
}
function dailyCheck() {
  if (!store.settings.dailyCheck) return;
  let last = 0;
  try { last = Number(localStorage.getItem('checked')) || 0; } catch {}
  if (Date.now() - last < 864e5) return;
  try { localStorage.setItem('checked', String(Date.now())); } catch {}
  checkUpdate(true);
}

// donate
const kofiUrl = () => (/^\w+$/.test(state.project.kofi || '') ? `https://ko-fi.com/${state.project.kofi}` : null);
const coins = () => (state.project.crypto || []).filter((c) => c.name && c.address);
const hasDonate = () => Boolean(kofiUrl() || coins().length);

function qr(text) {
  const code = window.qrcode(0, 'M');
  code.addData(text);
  code.make();
  const n = code.getModuleCount(), edge = 4;
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) d += `M${x + edge} ${y + edge}h1v1h-1z`;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n + edge * 2} ${n + edge * 2}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'QR code for this address');
  svg.setAttribute('shape-rendering', 'crispEdges');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}
function kofiCard() {
  return h('section', { class: 'cover kofi', vars: { '--c': COLOURS[0] } },
    h('span', { class: 'kofi-heart', 'aria-hidden': 'true' }, icon('heart')),
    h('div', {},
      h('h2', {}, state.project.name || state.project.kofi),
      h('p', {}, `ko-fi.com/${state.project.kofi}`)),
    h('a', { class: 'btn on-cover', href: kofiUrl(), target: '_blank', rel: 'noopener noreferrer' }, icon('heart'), 'Donate on Ko-fi'),
    h('small', {}, 'Opens in your browser.'));
}

function donateView() {
  const list = coins();
  const panel = h('div');
  const tabs = h('div');
  const pickCoin = (id) => {
    const c = list[id];
    if (list.length > 1) tabs.replaceChildren(segmented('Coin', list.map((x, i) => [i, x.name]), id, pickCoin));
    panel.replaceChildren(h('div', { class: 'coin' }, h('div', { class: 'qr' }, qr(c.address)),
      h('div', { class: 'coin-text' },
        h('p', { class: 'lede' }, `Scan with your wallet, or copy the address. Only send ${c.name}${c.network ? ` on the ${c.network} network` : ''}.`),
        h('p', { class: 'address' }, c.address),
        h('button', { class: 'btn solid', onclick: () => copy(c.address, 'Address', 0) }, icon('copy'), 'Copy address'),
        h('p', { class: 'lede' }, 'Before sending, check the first and last few characters match.'))));
  };
  if (list.length) pickCoin(0);
  return [
    h('h1', { class: 'page-title' }, 'Donate'),
    h('p', { class: 'lede' }, 'NightLatch is free, with no ads and nothing locked. If it is useful to you, a donation helps keep it going.'),
    kofiUrl() && kofiCard(),
    list.length > 0 && h('section', { class: 'group' }, h('h2', {}, 'Crypto'), tabs, panel),
  ];
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const pickFile = (accept) => new Promise((resolve) => {
  h('input', { type: 'file', accept, onchange: async (e) => { const f = e.target.files[0]; if (f) resolve(await f.text()); } }).click();
});

async function importFile() {
  const text = await pickFile('.csv,.json');
  if (text.trimStart().startsWith('{')) {
    passwordBox('Open backup', 'Enter the master password or recovery phrase this backup was made with.', 'Import', async (pw) => {
      const n = await v.mergeBackup(await v.openBackup(text, pw));
      render(); toast(n === 1 ? '1 item added' : `${n} items added`);
    });
    return;
  }
  try {
    const have = new Set(store.live().map((i) => JSON.stringify([i.title, i.url, i.username, i.password])));
    const found = t.importCsv(text);
    const fresh = found.filter((i) => !have.has(JSON.stringify([i.title, i.url, i.username, i.password])));
    await v.putMany(fresh);
    render();
    toast(`${fresh.length} imported${found.length > fresh.length ? `, ${found.length - fresh.length} already here` : ''}. Now delete the CSV file.`);
  } catch (e) { toast(e.message); }
}

// dialogs
function dialog(cls, ...kids) {
  const d = h('dialog', { class: cls }, ...kids);
  const leave = async () => { if (!d.dirty || await confirmBox('Discard your changes?', 'What you typed has not been saved.', 'Discard')) d.close(); };
  d.addEventListener('input', () => { d.dirty = true; });
  d.addEventListener('click', (e) => { if (e.target === d) leave(); });
  d.addEventListener('cancel', (e) => { if (e.target === d) { e.preventDefault(); leave(); } });
  d.addEventListener('close', () => {
    const toasts = d.querySelector('#toasts');
    d.remove();
    if (toasts) ([...document.querySelectorAll('dialog[open]')].at(-1) || document.body).append(toasts);
  });
  document.body.append(d);
  return d;
}
function confirmBox(title, text, yes) {
  return new Promise((resolve) => {
    let ok = false;
    const d = dialog('box', h('h2', {}, title), h('p', {}, text), h('div', { class: 'actions' },
      h('button', { class: 'btn solid', onclick: () => { ok = true; d.close(); } }, yes), h('button', { class: 'btn', onclick: () => d.close() }, 'Cancel')));
    d.addEventListener('close', () => resolve(ok));
    d.showModal();
  });
}
function formBox(title, text, fields, yes, run) {
  const err = h('p', { class: 'error', role: 'alert' });
  const go = h('button', { class: 'btn solid' }, yes);
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; go.disabled = true;
    try { await run(); d.close(); } catch (x) { err.textContent = x.message; }
    go.disabled = false;
  } }, h('h2', {}, title), h('p', {}, text), fields, err, h('div', { class: 'actions' }, go, h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Cancel')));
  const d = dialog('box', form);
  d.showModal();
}
const secretInput = (label, extra = {}) => { const input = h('input', { type: 'password', autocomplete: 'off', required: true, ...extra }); const el = h('label', { class: 'field' }, h('span', {}, label), input); el.input = input; return el; };
function passwordBox(title, text, yes, run) { const f = secretInput('Master password'); formBox(title, text, [f], yes, () => run(f.input.value)); }

function checkMaster(a, b) {
  if ([...a].length < 10) throw new Error('Use at least 10 characters.');
  if (score(a) < 3) throw new Error('That is too easy to guess. Try four or five unrelated words.');
  if (a !== b) throw new Error('The two passwords do not match.');
}
function changePasswordBox() {
  const cur = secretInput('Current master password or recovery phrase'), a = secretInput('New master password'), b = secretInput('New master password again');
  const m = meter();
  a.input.addEventListener('input', () => m.update(a.input.value));
  formBox('Change master password', v.hasRecovery() ? 'Your recovery phrase stays the same. If someone may have known the old password, replace the phrase too.' : 'You have no recovery phrase, so make sure you will remember the new one.', [cur, a, m, b], 'Change password', async () => {
    checkMaster(a.input.value, b.input.value);
    await v.changePassword(cur.input.value, a.input.value);
    toast('Master password changed');
  });
}

// recovery phrase
async function newPhrase() {
  return t.generate({ mode: 'words', words: PHRASE_WORDS }, phraseList(await loadWords())).split('-');
}
async function checkPhrase(text) {
  const all = new Set(await loadWords());
  const typed = splitPhrase(text);
  const odd = typed.find((w) => !all.has(w));
  if (odd) throw new Error(`“${odd}” is not one of the possible words. Check the spelling.`);
  if (!looksLikePhrase(text)) throw new Error(`The phrase has ${PHRASE_WORDS} words. You typed ${typed.length}.`);
  return cleanPhrase(text);
}

// show the words, then ask for two of them back before turning it on
function phraseSteps(words, { save, skip, skipLabel }) {
  const el = h('div', { class: 'phrase' });
  const show = () => el.replaceChildren(
    h('h2', {}, 'Your recovery phrase'),
    h('p', {}, 'If you forget your master password, these words let you set a new one. Write them down in order and keep them away from this Mac. They are only shown now.'),
    h('ol', { class: 'words' }, words.map((w) => h('li', {}, w))),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn solid', onclick: check }, 'I wrote them down'),
      h('button', { type: 'button', class: 'btn', onclick: () => copy(words.join(' '), 'Phrase') }, icon('copy'), 'Copy'),
      h('button', { type: 'button', class: 'btn', onclick: (e) => skip(e.currentTarget) }, skipLabel)));
  function check() {
    const first = t.randomInt(words.length);
    const ask = [first, (first + 1 + t.randomInt(words.length - 1)) % words.length].sort((a, b) => a - b);
    const inputs = ask.map((n) => h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', required: true, 'aria-label': `Word ${n + 1}` }));
    const err = h('p', { class: 'error', role: 'alert' });
    const ok = h('button', { class: 'btn solid' }, 'Turn on recovery');
    el.replaceChildren(h('form', { onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      if (!ask.every((n, i) => inputs[i].value.trim().toLowerCase() === words[n])) { err.textContent = 'Those do not match. Check what you wrote down.'; return; }
      ok.disabled = true; ok.textContent = 'Turning on';
      try { await save(words.join(' '), ok); } catch (x) { err.textContent = x.message; ok.disabled = false; ok.textContent = 'Turn on recovery'; }
    } },
    h('h2', {}, 'Check your copy'), h('p', {}, 'Type these two words from what you wrote down.'),
    ask.map((n, i) => h('label', { class: 'field' }, h('span', {}, `Word ${n + 1}`), inputs[i])), err,
    h('div', { class: 'actions' }, ok, h('button', { type: 'button', class: 'btn', onclick: show }, 'Show the words again'))));
    inputs[0].focus();
  }
  show();
  return el;
}

function recoveryBox() {
  passwordBox(v.hasRecovery() ? 'Replace recovery phrase' : 'Set up a recovery phrase', 'Enter your master password first.', 'Continue', async (pw) => {
    await v.checkPassword(pw);
    const words = await newPhrase();
    const d = dialog('box', phraseSteps(words, {
      save: async (phrase) => { await v.setRecovery(pw, phrase); d.close(); render(); toast('Recovery phrase is on'); },
      skip: () => d.close(), skipLabel: 'Cancel',
    }));
    d.showModal();
  });
}
const recoveryNotice = () => h('section', { class: 'notice' }, h('p', {}, h('strong', {}, 'Set up a recovery phrase'), ' so a forgotten master password does not lock you out.'), h('button', { class: 'btn solid', onclick: recoveryBox }, 'Set up'));

// item sheet
const FIELDS = {
  login: [['username', 'Username'], ['password', 'Password', 'secret'], ['totp', 'One-time code', 'totp'], ['url', 'Website', 'url'], ['notes', 'Notes', 'long']],
  card: [['holder', 'Name on card'], ['number', 'Card number', 'secret'], ['expiry', 'Expiry'], ['cvv', 'Security code', 'secret'], ['pin', 'PIN', 'secret'], ['notes', 'Notes', 'long']],
  note: [['notes', 'Note', 'long']],
};

let sheet = null;
function showSheet(content) {
  if (sheet) { sheet.firstElementChild.replaceChildren(content); sheet.scrollTop = 0; sheet.dirty = false; return; }
  sheet = dialog('sheet', h('div', {}, content));
  const mine = sheet;
  sheet.addEventListener('close', () => {
    if (sheet === mine) sheet = null;
    dropPreviews();
    render();
    // the page was redrawn, so put the keyboard back on what was open, or it starts from the top again
    if (document.activeElement === document.body) (main.querySelector(`[data-id="${mine.item}"]`) || main.querySelector('.row-open, .tile-open') || search).focus();
  });
  sheet.addEventListener('dragover', () => sheet?.querySelector('.drop')?.classList.add('over'));
  sheet.addEventListener('dragleave', (e) => { if (!mine.contains(e.relatedTarget)) mine.querySelector('.drop')?.classList.remove('over'); });
  sheet.addEventListener('drop', (e) => { const item = store.find(mine.item); if (item && mine.querySelector('.drop')) attach(item, e.dataTransfer.files); });
  sheet.showModal();
}

function openItem(id, from) {
  const draw = () => {
    const item = store.find(id);
    if (!item) { sheet?.close(); return; }
    showSheet(itemSheet(item));
    sheet.item = id;
  };
  if (from) morph(from, draw, () => sheet?.querySelector('.cover-head'));
  else draw();
}

// another window may have deleted it for good while this one had it open
function still(id, run) {
  const now = store.find(id);
  if (now) { run(now); return; }
  sheet?.close();
  toast('That item was deleted in another window.');
}

function itemSheet(item) {
  const link = item.type === 'login' && t.safeUrl(item.url);
  const fields = FIELDS[item.type].filter(([k]) => item[k]).map(([k, label, kind]) => fieldRow(item, k, label, kind));
  return h('article', {},
    cover(item, 'cover-head', h('h1', { vars: { '--len': Math.max(6, [...item.title].length) } }, item.title), h('button', { class: 'icon-btn on-cover-btn close', 'aria-label': 'Close', onclick: () => sheet.close() }, icon('close'))),
    h('div', { class: 'sheet-body' },
      h('div', { class: 'actions' },
        link && h('a', { class: 'btn solid', href: link, target: '_blank', rel: 'noopener noreferrer' }, icon('out'), 'Open website'),
        h('button', { class: 'btn', onclick: () => still(item.id, editItem) }, 'Edit'),
        h('button', { class: 'btn', 'aria-pressed': String(Boolean(item.pinned)), onclick: () => still(item.id, (now) => { v.put({ ...now, pinned: !item.pinned }).catch(saveFailed); openItem(item.id); }) }, icon('pin'), item.pinned ? 'Unpin' : 'Pin'),
        h('button', { class: 'btn', onclick: () => still(item.id, (now) => {
          v.put({ ...now, trashedAt: Date.now() }).catch(saveFailed);
          sheet.close();
          toast(`${item.title} moved to trash`, { label: 'Undo', run: () => restore(item.id) });
        }) }, icon('trash'), 'Delete')),
      fields.length ? h('dl', { class: 'fields' }, fields) : !item.files?.length && h('p', { class: 'lede' }, 'Nothing saved here yet. Choose Edit to add details.'),
      filesSection(item),
      item.history?.length > 0 && h('details', { class: 'history' }, h('summary', {}, 'Previous passwords'),
        h('dl', { class: 'fields' }, item.history.map((x) => fieldRow({ ...item, old: x.password }, 'old', `Until ${new Date(x.until).toLocaleDateString()}`, 'secret'))))));
}

// attachments
const PREVIEW = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];
const sizeOf = (n) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
let previews = [];
function dropPreviews() { previews.forEach((u) => URL.revokeObjectURL(u)); previews = []; }

async function attach(item, list) {
  const files = [...list];
  if (!files.length) return;
  toast(files.length === 1 ? `Adding ${files[0].name}` : `Adding ${files.length} files`);
  try {
    for (const f of files) await v.addFile(item.id, f);
    toast(files.length === 1 ? 'File added' : `${files.length} files added`);
  } catch (e) { toast(e.message); }
  if (sheet && !sheet.dirty) openItem(item.id);
}
const pickAny = () => new Promise((resolve) => { h('input', { type: 'file', multiple: true, onchange: (e) => resolve(e.target.files) }).click(); });

function filesSection(item) {
  dropPreviews();
  const files = item.files || [];
  const row = (f) => {
    const image = PREVIEW.includes(f.type);
    const pic = h(image ? 'button' : 'div', { class: 'file-pic', 'aria-label': image && `View ${f.name}`, onclick: image && (() => viewImage(f)) }, icon('clip'));
    if (image) {
      v.readFile(f).then((bytes) => {
        const url = URL.createObjectURL(new Blob([bytes], { type: f.type }));
        previews.push(url);
        pic.replaceChildren(h('img', { src: url, alt: '' }));
      }).catch(() => {});
    }
    return h('li', { class: 'file' }, pic,
      h('span', { class: 'row-text' }, h('strong', {}, f.name), h('span', {}, sizeOf(f.size))),
      h('button', { class: 'icon-btn', 'aria-label': `Save a copy of ${f.name}`, title: 'Save a copy', onclick: async () => {
        try { download(f.name, await v.readFile(f), 'application/octet-stream'); toast('The saved copy is not encrypted. Delete it when you are done.'); } catch (e) { toast(e.message); }
      } }, icon('down')),
      h('button', { class: 'icon-btn', 'aria-label': `Remove ${f.name}`, title: 'Remove', onclick: async () => {
        if (!await confirmBox(`Remove ${f.name}?`, 'It will be deleted from your vault.', 'Remove')) return;
        try { await v.removeFile(item.id, f.id); toast('File removed'); } catch (e) { saveFailed(e); }
        openItem(item.id);
      } }, icon('trash')));
  };
  return h('section', { class: 'files' },
    files.length > 0 && h('ul', {}, files.map(row)),
    h('button', { class: 'drop', onclick: async () => attach(item, await pickAny()) }, icon('clip'), files.length ? 'Add another file' : 'Add a file, or drop one here'));
}
async function viewImage(f) {
  try {
    const url = URL.createObjectURL(new Blob([await v.readFile(f)], { type: f.type }));
    const d = dialog('viewer', h('img', { src: url, alt: f.name }), h('button', { class: 'icon-btn on-cover-btn close', 'aria-label': 'Close', onclick: () => d.close() }, icon('close')));
    d.addEventListener('close', () => URL.revokeObjectURL(url));
    d.showModal();
  } catch (e) { toast(e.message); }
}
// dropping a file anywhere else would make the browser open it
for (const type of ['dragover', 'drop']) addEventListener(type, (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });

function restore(id) {
  const i = store.find(id);
  if (i) { const { trashedAt, ...rest } = i; v.put(rest).catch(saveFailed); render(); }
}

function fieldRow(item, key, label, kind) {
  const value = item[key];
  const dd = h('dd', {});
  const buttons = h('dd', { class: 'field-actions' });
  if (kind === 'totp') {
    dd.append(h('span', { class: 'totp', 'data-totp': value }, h('b', {}, '......'), h('i', { class: 'ring' })));
    tick(dd);
    watchCodes();
    buttons.append(copyBtn(label, () => copyCode(item)));
  } else if (kind === 'secret') {
    const text = h('span', { class: 'secret' }, '••••••••••');
    let shown = false;
    const eye = h('button', { class: 'icon-btn', 'aria-label': `Show ${label}`, 'aria-pressed': 'false', onclick: () => {
      shown = !shown;
      eye.setAttribute('aria-pressed', String(shown));
      text.replaceChildren(...(shown ? paint(value) : ['••••••••••']));
    } }, icon('eye'));
    dd.append(text);
    buttons.append(eye, copyBtn(label, () => copyFrom(item, key, label)));
  } else {
    dd.append(h('span', { class: kind === 'long' ? 'long' : '' }, value));
    buttons.append(copyBtn(label, () => copyFrom(item, key, label)));
  }
  return h('div', { class: 'field-row' }, h('dt', {}, label), dd, buttons);
}
const copyBtn = (label, run) => h('button', { class: 'icon-btn', 'aria-label': `Copy ${label}`, title: 'Copy', onclick: run }, icon('copy'));

function editItem(item, type = 'login') {
  const isNew = !item;
  const draft = item ? { ...item } : { id: t.newId(), type, title: '', createdAt: Date.now() };
  const err = h('p', { class: 'error', role: 'alert' });
  const preview = h('div');
  const drawPreview = () => preview.replaceChildren(cover(draft, 'cover-head', h('h1', { vars: { '--len': Math.max(6, [...draft.title].length) } }, draft.title || `New ${TYPES[draft.type].toLowerCase()}`)));
  const body = h('div', { class: 'edit-fields' });

  function input(key, label, kind) {
    const attrs = { name: key, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', 'data-1p-ignore': true, 'data-lpignore': 'true', oninput: (e) => { draft[key] = e.target.value; if (key === 'title') drawPreview(); if (key === 'password') bar.update(e.target.value); } };
    const el = kind === 'long' ? h('textarea', { rows: draft.type === 'note' ? '10' : '3', ...attrs, value: draft[key] || '' })
      : h('input', { type: kind === 'secret' ? 'password' : 'text', placeholder: { totp: 'Setup key from the website', url: 'example.com', expiry: 'MM/YY' }[key], ...attrs, value: draft[key] || '' });
    if (kind !== 'secret') return h('label', { class: 'field' }, h('span', {}, label), el);
    const eye = h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Show ${label}`, 'aria-pressed': 'false', onclick: () => { const on = el.type === 'password'; el.type = on ? 'text' : 'password'; eye.setAttribute('aria-pressed', String(on)); } }, icon('eye'));
    const field = h('div', { class: 'field' }, h('span', {}, label), h('div', { class: 'with-btn' }, el, eye));
    el.setAttribute('aria-label', label);
    if (key !== 'password') return field;
    const drawer = h('div', { class: 'gen-drawer', hidden: true });
    const toggle = h('button', { type: 'button', class: 'btn', onclick: () => {
      drawer.hidden = !drawer.hidden;
      if (!drawer.hidden) drawer.replaceChildren(generatorPanel((pw) => { draft.password = pw; el.value = pw; el.type = 'text'; eye.setAttribute('aria-pressed', 'true'); bar.update(pw); drawer.hidden = true; el.focus(); }));
    } }, 'Generate');
    field.querySelector('.with-btn').append(toggle);
    field.append(bar, drawer);
    bar.update(draft.password || '');
    return field;
  }
  const bar = meter();
  function drawBody() {
    body.replaceChildren(
      ...(isNew ? [segmented('Type', Object.entries(TYPES), draft.type, (id) => { draft.type = id; drawPreview(); drawBody(); })] : []),
      input('title', 'Name'), ...FIELDS[draft.type].map(([k, l, kind]) => input(k, l, kind)),
      h('div', { class: 'field' }, h('span', {}, 'Colour'), h('div', { class: 'swatches' }, COLOURS.map((c, n) => h('button', {
        type: 'button', vars: { '--c': c }, 'aria-label': `Colour ${n + 1}`, 'aria-pressed': String(draft.colour === c),
        onclick: (e) => { draft.colour = draft.colour === c ? undefined : c; drawPreview(); e.currentTarget.parentNode.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(COLOURS[i] === draft.colour))); },
      })))));
  }
  drawPreview(); drawBody();

  const back = () => (isNew ? sheet.close() : openItem(item.id));
  showSheet(h('form', { onsubmit: async (e) => {
    e.preventDefault();
    draft.title = draft.title.trim() || t.hostOf(draft.url || '');
    if (!draft.title) { err.textContent = 'Give it a name so you can find it later.'; body.querySelector('[name=title]').focus(); return; }
    if (draft.type === 'login' && draft.totp) { try { t.parseTotp(draft.totp); } catch (x) { err.textContent = `One-time code: ${x.message}`; return; } }
    if (draft.password && draft.password !== item?.password) {
      draft.passwordAt = Date.now();
      if (item?.password) draft.history = [{ password: item.password, until: Date.now() }, ...(item.history || [])].slice(0, 10);
    }
    // a file may have finished adding while this was open
    const now = store.find(draft.id);
    if (now?.files) draft.files = now.files; else delete draft.files;
    // left over from switching type halfway
    if (isNew) for (const [k] of Object.values(FIELDS).flat()) if (!FIELDS[draft.type].some(([mine]) => mine === k)) delete draft[k];
    try { await v.put(draft); toast('Saved'); } catch (x) { saveFailed(x); }
    openItem(draft.id);
  } }, preview, h('div', { class: 'sheet-body' }, body, err, h('div', { class: 'actions sticky' }, h('button', { class: 'btn solid' }, 'Save'), h('button', { type: 'button', class: 'btn', onclick: back }, 'Cancel')))));
  body.querySelector('[name=title]').focus();
}

// shell
const NAV = [
  [['home', 'Home'], ['login', 'Logins'], ['card', 'Cards'], ['note', 'Notes']],
  [['health', 'Health'], ['generator', 'Generator'], ['trash', 'Trash']],
];
let main, search, nav, marker;

function go(view) {
  state.view = view; state.query = '';
  search.value = '';
  render();
  main.scrollTop = 0;
}
function render(typing) {
  if (!store.unlocked || !main) return;
  const view = state.query.trim() ? 'search' : state.view;
  main.replaceChildren(...[views[view]()].flat().filter(Boolean));
  main.dataset.view = view;
  if (typing === true) markNav(view); else drawNav(view);
}
function drawNav(view) {
  const items = store.live();
  const counts = { login: 0, card: 0, note: 0 };
  for (const i of items) counts[i.type]++;
  const bad = healthNow();
  const risky = new Set([...bad.weak, ...bad.reused]).size;
  for (const b of nav.querySelectorAll('button[data-view]')) {
    const id = b.dataset.view;
    const tag = b.querySelector('.tag');
    const n = id === 'health' ? risky : counts[id] || 0;
    if (tag) {
      tag.textContent = n ? String(n) : '';
      tag.setAttribute('aria-label', n ? (id === 'health' ? `${n} to change` : `${n} saved`) : '');
    }
  }
  markNav(view);
}
function markNav(view) {
  let current = null;
  for (const b of nav.querySelectorAll('button[data-view]')) {
    if (b.dataset.view === view) { b.setAttribute('aria-current', 'page'); current = b; } else b.removeAttribute('aria-current');
  }
  moveMarker(current);
}
function moveMarker(to) {
  marker.classList.toggle('on', Boolean(to));
  if (!to) return;
  const first = !marker.dataset.placed;
  if (first) marker.style.transition = 'none';
  Object.assign(marker.style, { width: `${to.offsetWidth}px`, height: `${to.offsetHeight}px`, transform: `translate(${to.offsetLeft}px, ${to.offsetTop}px)` });
  if (first && to.offsetWidth) { marker.dataset.placed = '1'; marker.getBoundingClientRect(); marker.style.transition = ''; }
}

function mountShell() {
  search = h('input', { type: 'search', placeholder: 'Search your vault', 'aria-label': 'Search your vault', autocomplete: 'off', spellcheck: 'false',
    oninput: (e) => { state.query = e.target.value; render(true); },
    onkeydown: (e) => {
      // without preventDefault the same key press goes on to hit Close in the sheet it just opened
      if (e.key === 'Enter' && state.query.trim()) { e.preventDefault(); main.querySelector('.row-open')?.click(); }
      if (e.key === 'Escape') go(state.view);
    } });
  const navItem = ([id, label]) => h('button', { 'data-view': id, onclick: () => go(id) }, navIcon(id), h('span', { class: 'nav-label' }, label),
    ['login', 'card', 'note', 'health'].includes(id) && h('span', { class: `tag${id === 'health' ? ' alert' : ''}` }));
  marker = h('div', { class: 'marker', 'aria-hidden': 'true' });
  nav = h('nav', { 'aria-label': 'Vault' }, marker,
    NAV.map((group) => h('div', { class: 'nav-group' }, group.map(navItem))),
    h('div', { class: 'nav-group nav-foot' },
      hasDonate() && navItem(['donate', 'Donate']),
      repoUrl() && h('a', { href: repoUrl(), target: '_blank', rel: 'noopener noreferrer' }, navIcon('github'), h('span', { class: 'nav-label' }, 'GitHub'), icon('out')),
      navItem(['settings', 'Settings'])));
  new ResizeObserver(() => { delete marker.dataset.placed; moveMarker(nav.querySelector('[aria-current]')); }).observe(nav);
  main = h('main', {});
  app.replaceChildren(h('div', { class: 'shell' },
    h('aside', {}, h('div', { class: 'wordmark' }, 'NightLatch'), nav),
    h('div', { class: 'stage' },
      h('header', { class: 'topbar' },
        h('label', { class: 'search' }, icon('search'), search, h('kbd', {}, '⌘K')),
        h('button', { class: 'btn solid', 'aria-label': 'Add', onclick: () => editItem(null, ['card', 'note'].includes(state.view) ? state.view : 'login') }, icon('plus'), h('span', { class: 'hide-narrow' }, 'Add')),
        h('button', { class: 'icon-btn', 'aria-label': 'Lock vault', title: 'Lock vault (⌘L)', onclick: () => lock() }, icon('lock')),
        themeButton()),
      main)));
  render();
  window.macApp?.setLocked(false);
  let told = false;
  v.onBackup(() => {
    if (main.dataset.view === 'trash') loadGone();
    if (store.backupError && !told) { told = true; toast(`The automatic backup could not be written. ${store.backupError}`); }
    if (!store.backupError) told = false;
  });
  watchVault();
  dailyCheck();
}

// lock
// reloading is the easiest way to be sure nothing decrypted is left in memory
let locking = false;
async function lock(force) {
  if (!store.unlocked || locking) return;
  locking = true;
  const until = Date.now() + 4000;
  while (store.unsaved && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  if (clearAt) { clearAt = 1; await clearClipboard(); }
  if (force !== true && store.unsaved) { locking = false; toast('Still saving. Try again in a moment.'); return; }
  location.reload();
}
// Two clocks. The wall clock keeps counting while the Mac sleeps, the other one can't be
// fooled by someone setting the date back. Whichever says more time has passed wins.
let active = Date.now();
let activeTick = performance.now();
let idleTimer;
const idleFor = () => Math.max(Date.now() - active, performance.now() - activeTick);
const timeLeft = () => (store.doc?.settings?.autoLock ?? v.DEFAULT_SETTINGS.autoLock) * 60000 - idleFor();
const touched = () => { active = Date.now(); activeTick = performance.now(); };
function watchIdle() {
  clearTimeout(idleTimer);
  if (!store.unlocked) return;
  if (timeLeft() <= 0) lock(true); else idleTimer = setTimeout(watchIdle, timeLeft() + 20);
}
function unlocked() { touched(); watchIdle(); }
// false if it should already have locked, like when a laptop wakes up
function stillHere() {
  if (store.unlocked && timeLeft() <= 0) { lock(true); return false; }
  touched();
  return true;
}
for (const e of ['pointerdown', 'keydown', 'wheel', 'pointermove']) addEventListener(e, stillHere, { passive: true, capture: true });

async function tick(scope = document) {
  for (const el of scope.querySelectorAll('[data-totp]')) {
    try {
      const { code, left, period } = await t.totp(el.dataset.totp);
      el.querySelector('b').textContent = code.replace(/^(\d{3,4})(\d{3,4})$/, '$1 $2');
      el.querySelector('.ring').style.setProperty('--left', left / period);
    } catch { el.querySelector('b').textContent = 'Setup key not valid'; }
  }
}
// only runs while a code is on screen
let codeTimer = null;
function watchCodes() {
  codeTimer ??= setInterval(() => {
    if (!document.hidden && document.querySelector('[data-totp]')) { tick(); return; }
    clearInterval(codeTimer);
    codeTimer = null;
  }, 1000);
}

// pick up changes made in another window
async function catchUp() {
  if (!store.unlocked || !main) return;
  if (timeLeft() <= 0) { lock(true); return; } // timers stop while a computer sleeps
  try {
    if (await v.sync() && !document.querySelector('dialog[open]') && !['generator', 'settings'].includes(main.dataset.view)) render();
  } catch (e) { if (e instanceof v.PasswordChanged) saveFailed(e); }
}
// the mac app only needs to keep looking if the browser version is on too
let vaultTimer;
function watchVault() {
  clearInterval(vaultTimer);
  if (main && !document.hidden && (!inMac || state.status.web)) vaultTimer = setInterval(catchUp, 4000);
}
document.addEventListener('visibilitychange', () => {
  watchVault();
  if (document.hidden) return;
  if (document.querySelector('[data-totp]')) { tick(); watchCodes(); }
  watchIdle();
  catchUp();
});
addEventListener('focus', () => catchUp());

function gateFoot() {
  return h('div', { class: 'gate-foot' },
    hasDonate() && h('button', { class: 'link', onclick: () => { const d = dialog('box wide', donateView(), h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => d.close() }, 'Close'))); d.showModal(); } }, 'Donate'),
    repoUrl() && h('a', { class: 'link', href: repoUrl(), target: '_blank', rel: 'noopener noreferrer' }, 'GitHub'));
}

function resetBox(enter) {
  const phrase = h('textarea', { rows: '3', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', required: true });
  const a = secretInput('New master password'), b = secretInput('New master password again');
  const m = meter();
  a.input.addEventListener('input', () => m.update(a.input.value));
  formBox('Set a new master password', `Type the ${PHRASE_WORDS} words of your recovery phrase in order.`,
    [h('label', { class: 'field' }, h('span', {}, 'Recovery phrase'), phrase), a, m, b], 'Reset and unlock', async () => {
      const words = await checkPhrase(phrase.value);
      checkMaster(a.input.value, b.input.value);
      await v.resetWithPhrase(words, a.input.value);
      unlocked();
      setTimeout(async () => { await enter(); toast('Master password changed. Your phrase still works.'); }, 60);
    });
}

async function noPhraseBox() {
  const yes = await confirmBox('No recovery phrase', 'This vault was never given one, so its password cannot be reset. You can start a new vault. The old one is kept beside it, and can be imported if you remember the password.', 'Start a new vault');
  if (!yes) return;
  try { await v.api('/api/vault/set-aside', {}); location.reload(); } catch (e) { toast(e.message); }
}

function gate({ exists, recovery, damaged, backup, daily = [] }) {
  const err = h('p', { class: 'error', role: 'alert' });
  const pw = h('input', { type: 'password', placeholder: exists ? 'Master password' : 'Choose a master password', 'aria-label': 'Master password', autocomplete: 'off', required: true });
  const again = exists ? null : h('input', { type: 'password', placeholder: 'Type it again', 'aria-label': 'Master password again', autocomplete: 'off', required: true });
  const go = h('button', { class: 'go', 'aria-label': exists ? 'Unlock' : 'Create vault', title: exists ? 'Unlock' : 'Create vault' }, icon('arrow'));
  const m = exists ? null : meter();
  m && pw.addEventListener('input', () => m.update(pw.value));

  const enter = (from = go) => growFrom(from, mountShell, 900);
  const mark = h('h1', { class: 'gate-mark', 'aria-label': 'NightLatch' }, 'NightLatch');
  const form = h('form', { class: 'gate-form', onsubmit: async (e) => {
    e.preventDefault();
    if (form.classList.contains('busy')) return;
    err.textContent = '';
    let first = pw.value;
    try {
      if (!exists) checkMaster(pw.value, again.value);
      form.classList.add('busy');
      if (!exists && damaged) await v.api('/api/vault/set-aside', {}); // kept beside the new one
      await (exists ? v.unlock(pw.value) : v.create(pw.value));
      unlocked();
      pw.value = ''; if (again) again.value = '';
      if (exists) { await enter(); return; }
      const master = first;
      first = '';
      const words = await newPhrase();
      form.replaceWith(h('div', { class: 'gate-form' }, phraseSteps(words, {
        save: async (phrase, button) => { await v.setRecovery(master, phrase); await enter(button); toast('Recovery phrase is on'); },
        skip: enter, skipLabel: 'Skip for now',
      })));
      mark.classList.add('small');
    } catch (x) {
      err.textContent = x.conflict ? 'A vault already exists here. Reload to unlock it.' : x.message;
      form.classList.remove('busy');
      pw.select();
    }
  } },
  exists ? h('div', { class: 'pill' }, pw, go) : [h('div', { class: 'pill' }, pw), m, h('div', { class: 'pill' }, again, go)],
  err,
  exists ? h('div', { class: 'gate-help' }, h('button', { type: 'button', class: 'link', onclick: () => (recovery ? resetBox(enter) : noPhraseBox()) }, 'Forgot it?'))
    : h('div', { class: 'gate-help' }, h('p', {}, 'This is the one password you need to remember. Next you get a recovery phrase in case you forget it.'),
      h('button', { type: 'button', class: 'link', onclick: async () => {
        const text = await pickFile('.json');
        passwordBox('Restore a backup', 'Enter the master password or recovery phrase this backup was made with.', 'Restore', async (p) => {
          const opened = await v.openBackup(text, p);
          if (damaged) await v.api('/api/vault/set-aside', {});
          await v.restoreFresh(opened); unlocked(); setTimeout(enter, 60);
        });
      } }, 'Restore from a backup')));

  // the vault can't be opened, but the automatic backup is still there
  const rescue = !exists && (damaged || backup > 0 || daily.length > 0) && h('div', { class: 'rescue' },
    h('p', {}, h('strong', {}, damaged ? 'Your vault file is damaged.' : 'Your vault file is missing.'),
      backup ? ` The automatic backup has ${backup === 1 ? '1 item' : `${backup} items`} from it.`
        : daily.length ? ` There is a copy of the whole vault from ${new Date(daily[0].at).toLocaleDateString()}.`
          : ' There is no automatic backup here. You can restore a backup file below, or start again.'),
    !backup && daily.length > 0 && h('button', { type: 'button', class: 'btn solid', onclick: () => passwordBox('Restore the saved copy', 'Enter your master password or recovery phrase.', 'Restore', async (secret) => {
      const r = await v.restoreDaily(daily, secret, damaged);
      unlocked();
      setTimeout(async () => { await enter(); toast(`Restored the copy from ${new Date(r.at).toLocaleDateString()}`); }, 60);
    }) }, 'Restore that copy'),
    backup > 0 && h('button', { type: 'button', class: 'btn solid', onclick: () => passwordBox('Restore from the automatic backup', 'Enter your master password or recovery phrase.', 'Restore', async (secret) => {
      const r = await v.restoreFromBackup(secret, damaged);
      unlocked();
      setTimeout(async () => { await enter(); toast(r.lost ? `${r.items} restored. ${r.lost} could not be read.` : r.items === 1 ? '1 item restored' : `${r.items} items restored`); }, 60);
    }) }, 'Restore from the backup'));
  if (rescue) form.prepend(rescue);

  app.replaceChildren(h('div', { class: 'gate', role: 'main' }, h('div', { class: 'gate-top' }, themeButton()),
    mark, form, gateFoot()));
  pw.focus();
}

// keys and menu
const commands = {
  lock: () => lock(),
  'lock-now': () => lock(true),
  status: async () => { state.status = await v.api('/api/status'); watchVault(); if (main?.dataset.view === 'settings' && !document.querySelector('dialog[open]')) render(); },
  new: () => { if (main && !document.querySelector('dialog[open]')) editItem(); },
  update: () => { if (document.querySelector('dialog[open]')) return; if (main) { openSettings('about'); checkUpdate(); } else updateBox(); },
  find: () => { if (main && !document.querySelector('dialog[open]')) search.select(); },
};
// quick search runs in its own window, but the vault stays in this one. it only gets names back
window.macApp?.onQuick(async ({ type, query, id, field }) => {
  if (!main || !stillHere()) return { locked: true };
  if (type === 'search') {
    const items = query.trim() ? find(query) : store.live().sort(byUse);
    return { total: store.live().length, items: items.slice(0, 6).map((i) => ({
      id: i.id, title: i.title, sub: subtitle(i), letter: letterOf(i), colour: colourOf(i), dark: DARK_TEXT.has(colourOf(i)),
      main: i[mainSecret(i)[0]] ? mainSecret(i)[1] : null, user: Boolean(i.username), code: Boolean(i.totp), site: Boolean(i.type === 'login' && t.safeUrl(i.url)),
    })) };
  }
  if (type === 'password') {
    await v.api('/api/clipboard', { text: t.generate(state.gen, state.gen.mode === 'words' ? await loadWords() : null), seconds: store.settings.clipboard });
    return { done: 'New password copied' };
  }
  const item = store.find(id);
  if (!item || item.trashedAt) return { error: 'That item is gone.' };
  if (type === 'site') return { url: t.safeUrl(item.url) };
  if (type === 'open') { if (!document.querySelector('dialog[open]')) openItem(id); return {}; }
  const [key, name] = { user: ['username', 'Username'], code: ['totp', 'Code'] }[field] || mainSecret(item);
  if (!item[key]) return { error: `No ${name.toLowerCase()} saved.` };
  await v.api('/api/clipboard', { text: key === 'totp' ? (await t.totp(item.totp)).code : item[key], seconds: store.settings.clipboard });
  v.touch(id).catch(saveFailed);
  return { done: `${name} copied` };
});

window.macApp?.setTheme(root.dataset.theme);
window.macApp?.setLocked(true);
window.macApp?.onCommand((name) => commands[name]?.());
addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
  // cmd+n and cmd+l belong to the browser, the mac app gets them from its menu
  const cmd = { k: 'find', f: 'find' }[e.key.toLowerCase()];
  if (cmd && main) { e.preventDefault(); commands[cmd](); }
});
addEventListener('beforeunload', (e) => { if (store.unsaved && !locking) e.preventDefault(); });

(async () => {
  try {
    state.status = await v.api('/api/status');
    state.project = await (await fetch('/project.json')).json();
    gate(await v.peek());
  } catch (e) {
    app.replaceChildren(h('div', { class: 'gate' }, h('div', { class: 'gate-form' }, h('p', { class: 'error', role: 'alert' }, e.message || 'NightLatch is not running.'), h('button', { class: 'btn', onclick: () => location.reload() }, 'Try again'))));
  }
})();
