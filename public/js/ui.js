// everything is added as text, never innerHTML
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'vars') for (const [n, x] of Object.entries(v)) el.style.setProperty(n, x);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}

const PATHS = {
  clip: 'm19.5 11.5-7.6 7.6a4.6 4.6 0 0 1-6.5-6.5l8-8a3 3 0 0 1 4.3 4.3l-7.9 7.9a1.5 1.5 0 0 1-2.1-2.1l7-7',
  down: 'M12 4v11M7.5 10.8 12 15.3l4.5-4.5M5 20h14',
  trash: 'M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM16 16l4.5 4.5',
  plus: 'M12 5v14M5 12h14',
  copy: 'M9 9h11v11H9zM15 9V4H4v11h5',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 14.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6Z',
  pin: 'M9 4h6l-.8 6 3.3 3.5H6.5L9.8 10zM12 13.5V20',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  close: 'M6 6l12 12M18 6 6 18',
  out: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3L20 9.3M20 4.5v4.8h-4.8',
  heart: 'M12 20S4 15.2 4 9.3A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.3C20 15.2 12 20 12 20Z',
  code: 'M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 5l-3 14',
  arrow: 'M5 12h14M13 6l6 6-6 6',
};
// body fills in when selected, detail is cut out of it, line stays a line
const NAV_PATHS = {
  home: { body: 'M4 10.9 12 4.2l8 6.7V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', detail: 'M12 20v-5' },
  login: { body: 'M8 7.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z', detail: 'M8 12h.01', line: 'M12.5 12H21v3.3M17 12v2.8' },
  card: { body: 'M5.5 5.5h13A2.5 2.5 0 0 1 21 8v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16V8a2.5 2.5 0 0 1 2.5-2.5z', detail: 'M3.8 10h16.4M7 14.7h3' },
  note: { body: 'M7.5 3.5H14l5 5v9.5a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 18V6a2.5 2.5 0 0 1 2.5-2.5z', detail: 'M9 12.5h6M9 16.2h3.5' },
  health: { body: 'M12 3.5 19 6v5.5c0 4.3-2.8 7.5-7 9-4.2-1.5-7-4.7-7-9V6z', detail: 'm8.9 11.9 2.2 2.2 4-4.2' },
  generator: { body: 'M7.5 4h9A3.5 3.5 0 0 1 20 7.5v9a3.5 3.5 0 0 1-3.5 3.5h-9A3.5 3.5 0 0 1 4 16.5v-9A3.5 3.5 0 0 1 7.5 4z', detail: 'M8.6 8.6h.01M12 12h.01M15.4 15.4h.01', dots: true },
  trash: { body: 'M6 7.5h12l-.8 10.8a2 2 0 0 1-2 1.9H8.8a2 2 0 0 1-2-1.9z', detail: 'M10.2 11.5v4.7M13.8 11.5v4.7', line: 'M4 7.5h16M9.5 7.3V5a1.2 1.2 0 0 1 1.2-1.2h2.6A1.2 1.2 0 0 1 14.5 5v2.3' },
  settings: { body: 'M15.5 5.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM8.5 13.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5z', line: 'M4 8h9M18 8h2M4 16h2M11 16h9' },
  donate: { body: 'M12 19.8S4 15.2 4 9.5A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 8 2.3c0 5.7-8 10.3-8 10.3z' },
  github: { line: 'M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 5l-3 14' },
};
export function navIcon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const { dots, ...layers } = NAV_PATHS[name];
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `icon nav-icon${dots ? ' dots' : ''}`);
  for (const [layer, d] of Object.entries(layers)) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('class', layer);
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}
export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', PATHS[name]);
  svg.append(p);
  return svg;
}

export function toast(text, action) {
  const box = document.getElementById('toasts');
  const el = h('div', { class: 'toast' }, h('span', {}, text), action && h('button', { onclick: () => { action.run(); el.remove(); } }, action.label));
  // dialogs are in the top layer, so the toast has to go inside
  ([...document.querySelectorAll('dialog[open]')].at(-1) || document.body).append(box);
  box.replaceChildren(el);
  setTimeout(() => el.remove(), action ? 7000 : 3200);
}

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Runs change() inside a circle that grows out of origin.
// One at a time: skipping a running transition left the screen in a mess, so speed it up and wait.
let running = null;
export async function growFrom(origin, change, duration = 750) {
  while (running) { running.hurry(); await running.done; }
  if (!document.startViewTransition || reduced() || document.hidden) { change(); return; }
  const b = origin.getBoundingClientRect();
  const x = b.left + b.width / 2, y = b.top + b.height / 2;
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const root = document.documentElement;
  let anim = null, rushed = false, finish;
  running = {
    hurry() { rushed = true; anim?.updatePlaybackRate(4); },
    done: new Promise((resolve) => { finish = resolve; }),
  };
  root.style.setProperty('--grow-x', `${x}px`);
  root.style.setProperty('--grow-y', `${y}px`);
  root.classList.add('growing');
  const t = document.startViewTransition(change);
  const stuck = setTimeout(() => t.skipTransition(), duration + 2000);
  try {
    await t.ready;
    anim = root.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration, easing: 'cubic-bezier(.65, 0, .15, 1)', fill: 'both', pseudoElement: '::view-transition-new(root)' },
    );
    if (rushed) anim.updatePlaybackRate(4);
    await t.finished;
  } catch {}
  clearTimeout(stuck);
  anim?.cancel(); // or it sticks around for the next one
  root.classList.remove('growing');
  running = null;
  finish();
}

export const hurry = () => running?.hurry();

// tile turns into the sheet header
export async function morph(from, change, getTo) {
  if (!document.startViewTransition || reduced() || running) { change(); return; }
  if (from) from.style.viewTransitionName = 'cover';
  const t = document.startViewTransition(() => {
    if (from) from.style.viewTransitionName = '';
    change();
    const to = getTo?.();
    if (to) to.style.viewTransitionName = 'cover';
  });
  try { await t.finished; } catch {}
  const to = getTo?.();
  if (to) to.style.viewTransitionName = '';
}
