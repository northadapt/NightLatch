import { h, icon } from './ui.js';

const { quick } = window;
let items = [];
let at = 0;
let busy = false;
let latest = 0;
let searching = null;
let mouse = null;

const input = h('input', { type: 'text', placeholder: 'Find a login', 'aria-label': 'Find a login', role: 'combobox', 'aria-controls': 'results', 'aria-expanded': 'true', autocomplete: 'off', spellcheck: 'false', oninput: () => { searching = search(); } });
const list = h('ul', { id: 'results', role: 'listbox' });
const foot = h('footer');
const box = h('div', {}, h('label', {}, icon('search'), input), list, foot);
document.body.append(box);
new ResizeObserver(() => quick.height(box.offsetHeight)).observe(box);

const say = (...text) => { items = []; list.replaceChildren(h('li', { class: 'say', role: 'presentation' }, h('span', {}, ...text))); foot.hidden = true; };

async function search() {
  const mine = ++latest;
  const r = await quick.ask({ type: 'search', query: input.value });
  if (mine !== latest) return;
  document.body.classList.toggle('locked', Boolean(r.locked));
  if (r.locked) { say(h('strong', {}, 'NightLatch is locked.'), ' Press Enter to unlock it.'); return; }
  if (r.error) { say(r.error); return; }
  if (!r.items.length) { say(r.total ? 'Nothing matches that.' : 'Your vault is empty.'); return; }
  items = r.items;
  at = 0;
  draw();
}

// the list opening under a still mouse isn't a hover
function hover(e, n) {
  const moved = mouse && (mouse.x !== e.screenX || mouse.y !== e.screenY);
  mouse = { x: e.screenX, y: e.screenY };
  if (moved && at !== n) { at = n; draw(); }
}

function draw() {
  list.replaceChildren(...items.map((i, n) => h('li', { id: `r${n}`, role: 'option', 'aria-selected': String(n === at), onmousemove: (e) => hover(e, n), onclick: () => { at = n; act('copy'); } },
    h('div', { class: `cover cover-chip ${i.dark ? 'on-light' : ''}`, vars: { '--c': i.colour } }, h('span', { class: 'glyph', 'aria-hidden': 'true' }, i.letter)),
    h('span', { class: 'row-text' }, h('strong', {}, i.title), h('span', {}, i.sub)),
    n === at && i.main && h('span', { class: 'hint' }, `Copy ${i.main.toLowerCase()}`))));
  input.setAttribute('aria-activedescendant', `r${at}`);
  const i = items[at];
  const key = (k, label) => h('span', {}, h('kbd', {}, k), label);
  foot.hidden = false;
  foot.replaceChildren(...[i.main ? key('↩', 'Copy') : key('↩', 'Open'), i.user && key('⌘U', 'Username'), i.code && key('⌘T', 'Code'), i.site && key('⌘O', 'Website'), key('⌘E', 'Show')].filter(Boolean));
}

async function act(type, field) {
  await searching; // enter can beat the results
  const i = items[at];
  if (busy || !i) return;
  if (type === 'copy' && !field && !i.main) type = 'open';
  busy = true;
  const r = await quick.ask({ type, field, id: i.id }).catch((e) => ({ error: e.message }));
  if (r.done) {
    say(h('strong', {}, r.done), ` from ${i.title}`);
    await new Promise((done) => setTimeout(done, 650));
  }
  busy = false;
  if (r.locked) { search(); return; }
  if (r.error) { say(r.error); return; }
  quick.hide();
}

addEventListener('keydown', (e) => {
  const cmd = e.metaKey || e.ctrlKey;
  const run = {
    Escape: () => (input.value ? (input.value = '', searching = search()) : quick.hide()),
    ArrowDown: () => { if (items.length) { at = (at + 1) % items.length; draw(); } },
    ArrowUp: () => { if (items.length) { at = (at + items.length - 1) % items.length; draw(); } },
    Enter: () => (document.body.classList.contains('locked') ? quick.unlock() : act('copy')),
    ...(cmd && { u: () => act('copy', 'user'), t: () => act('copy', 'code'), o: () => act('site'), e: () => act('open') }),
  }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (run) { e.preventDefault(); run(); }
});

// don't leave names sitting in a hidden window
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { latest++; items = []; list.replaceChildren(); foot.hidden = true; }
});

quick.onShow(() => {
  try { document.documentElement.dataset.theme = localStorage.getItem('theme') || document.documentElement.dataset.theme; } catch {}
  input.value = '';
  busy = false;
  mouse = null;
  input.focus();
  searching = search();
});
