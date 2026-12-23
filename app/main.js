import { spawn } from 'node:child_process';
import { app, BrowserWindow, Menu, Tray, ipcMain, clipboard, dialog, globalShortcut, nativeTheme, powerMonitor, protocol, screen, session, shell } from 'electron';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi, vaultDir } from '../core/api.js';
import { serve, PORT } from '../core/server.js';
import { ROOT, appBlocked, applyApp, createUpdater, fixName } from '../core/update.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'nightlatch://app';
const prefsFile = path.join(vaultDir(), 'app.json');

// same folder it used before the L got its capital
if (process.platform === 'darwin') app.setPath('userData', path.join(app.getPath('appData'), 'Nightlatch'));

// Only what we know, in the shape we expect. A mangled file must not switch anything on.
function tidy(p) {
  const ok = p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  const out = {};
  if (ok.theme === 'light' || ok.theme === 'dark') out.theme = ok.theme;
  if (typeof ok.shortcut === 'string' && ok.shortcut.length < 60) out.shortcut = ok.shortcut;
  if (typeof ok.tray === 'boolean') out.tray = ok.tray;
  if (ok.web === true) out.web = true;
  if (typeof ok.copy === 'string' && path.isAbsolute(ok.copy)) out.copy = ok.copy;
  return out;
}
let prefs = {};
try { prefs = tidy(JSON.parse(fs.readFileSync(prefsFile, 'utf8'))); } catch {}
function savePrefs(change) {
  prefs = tidy({ ...prefs, ...change });
  try {
    fs.mkdirSync(vaultDir(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${prefsFile}.tmp`, JSON.stringify(prefs), { mode: 0o600 });
    fs.renameSync(`${prefsFile}.tmp`, prefsFile);
  } catch (e) { console.error('savePrefs', e.message); }
}

let win = null;
let quitting = false;
let web = null;

protocol.registerSchemesAsPrivileged([
  { scheme: 'nightlatch', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// the window never needs the internet, and this stops chromium phoning home too
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('no-proxy-server');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
// hidden windows are allowed to sleep, but the auto lock can't be a minute late
app.commandLine.appendSwitch('disable-features', 'IntensiveWakeUpThrottling');

// a debugger attached to the window could read an unlocked vault, so the real app won't start with one
if (app.isPackaged && ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins', 'inspect', 'inspect-brk'].some((s) => app.commandLine.hasSwitch(s))) {
  console.error('NightLatch does not run with a debugger attached.');
  app.exit(1);
}

if (!app.requestSingleInstanceLock()) app.exit();
app.on('second-instance', () => { if (app.isReady()) showWindow(); });

// only clear the clipboard if our text is still on it
let wipeTimer = null;
let copied = null;
function wipe() {
  clearTimeout(wipeTimer);
  if (copied !== null && clipboard.readText() === copied) clipboard.clear();
  copied = null;
}
function copy(text, seconds) {
  clearTimeout(wipeTimer);
  clipboard.writeText(text);
  copied = seconds ? text : null;
  if (seconds) wipeTimer = setTimeout(wipe, seconds * 1000);
}

const bundle = path.resolve(app.getPath('exe'), '..', '..', '..');
function openAgain(where) {
  // wait for this process to quit, then open the app
  spawn('/bin/sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; open "$2"', 'sh', String(process.pid), where], { detached: true, stdio: 'ignore' }).unref();
  app.quit();
}
const renamed = app.isPackaged && fixName(bundle, fs);
if (renamed) openAgain(renamed);

const chip = process.arch === 'arm64' || app.runningUnderARM64Translation ? 'arm64' : 'x64';
const updater = createUpdater({
  version: app.getVersion(),
  repo: JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'project.json'), 'utf8')).repo,
  asset: `Nightlatch-${chip}.zip`,
  blocked: () => (app.isPackaged ? appBlocked(bundle) : 'This copy is running from source. Update the folder instead.'),
  apply: (file, version) => applyApp(file, version, bundle),
  restart: () => openAgain(bundle),
});

// localhost site, off by default
let webJob = Promise.resolve();
const setWeb = (on) => (webJob = webJob.then(() => switchWeb(on)));
async function switchWeb(on) {
  let error;
  if (on && !web) {
    try { web = await serve(createApi({ updater, copyTo }), PORT); } catch (e) {
      error = e.code === 'EADDRINUSE' ? `Port ${PORT} is being used by something else.` : e.message;
    }
  } else if (!on && web) { await web.close(); web = null; }
  if (!error) savePrefs({ web: Boolean(web) });
  return { web: web ? web.url : null, error };
}

const copyTo = () => prefs.copy || null;
const api = createApi({
  updater,
  copyTo,
  extras: {
    status: () => ({ app: true, web: web ? web.url : null, ...macState() }),
    clipboard: copy,
    web: setWeb,
    // the folder is picked in a system window, the page never gets to name one
    copy: async ({ pick, off }) => {
      if (off) { savePrefs({ copy: null }); return; }
      if (!pick) return;
      const r = await dialog.showOpenDialog(win, { title: 'Second copy of the backup', message: 'Choose where to keep a second copy of your backup', buttonLabel: 'Keep it here', properties: ['openDirectory', 'createDirectory'] });
      if (!r.canceled && r.filePaths[0]) savePrefs({ copy: r.filePaths[0] });
    },
    app: ({ shortcut, tray: on }) => {
      if (SHORTCUTS.some(([id]) => id === shortcut)) { savePrefs({ shortcut }); setShortcut(); }
      if (typeof on === 'boolean') { savePrefs({ tray: on }); setTray(); }
      return macState();
    },
  },
});

const openOutside = (url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); };
const send = (name) => win?.webContents.send('command', name);

// shows for a moment when a hidden window comes back, so it has to match the theme
const backgroundFor = (theme) => (theme === 'light' ? '#ffffff' : '#000000');
ipcMain.on('theme', (_e, theme) => {
  if (theme !== 'light' && theme !== 'dark') return;
  win?.setBackgroundColor(backgroundFor(theme));
  quickWin?.setBackgroundColor(backgroundFor(theme));
  if (prefs.theme !== theme) savePrefs({ theme });
});

// the release check reads these lines to see that the app really opens
function opened(name, w) {
  w.webContents.once('did-finish-load', () => console.log(`opened ${name}`));
  w.webContents.once('did-fail-load', (_e, code, why) => console.error(`${name} did not load: ${why} (${code})`));
}

// if the page behind a window crashes, load it again. it comes back locked
function revive(w) {
  let last = 0;
  w.webContents.on('render-process-gone', (_e, { reason }) => {
    if (reason === 'clean-exit' || Date.now() - last < 10000) return;
    last = Date.now();
    if (w === win) { locked = true; drawTray(); }
    w.reload();
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 820, minWidth: 420, minHeight: 560,
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 20 },
    backgroundColor: backgroundFor(prefs.theme || (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')),
    webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  // closing just hides it, so quick search keeps working. auto lock still runs
  win.on('close', (e) => {
    if (quitting || process.platform !== 'darwin') return;
    e.preventDefault();
    if (win.isFullScreen()) { win.once('leave-full-screen', () => win.hide()); win.setFullScreen(false); } else win.hide();
  });
  win.webContents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`${ORIGIN}/`)) e.preventDefault(); });
  // still saving, so quit once that's done. a save that takes 5 seconds isn't going to finish
  let since = 0;
  win.webContents.on('will-prevent-unload', (e) => {
    if (!quitting) return;
    const now = Date.now();
    if (now - since > 8000) since = now; // a new try at quitting, not the same one still waiting
    if (now - since > 5000) { e.preventDefault(); return; }
    quitting = false;
    setTimeout(() => app.quit(), 250);
  });
  revive(win);
  win.on('closed', () => { win = null; });
  opened('window', win);
  win.loadURL(`${ORIGIN}/`);
}

function showWindow() {
  if (!win) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
const sendTo = (name) => { showWindow(); send(name); };

// quick search
const SHORTCUTS = [
  ['CommandOrControl+Shift+Space', '⇧⌘ Space'],
  ['Alt+Space', '⌥ Space'],
  ['Alt+Shift+Space', '⌥⇧ Space'],
  ['Control+Alt+Space', '⌃⌥ Space'],
  ['off', 'Off'],
];
let quickWin = null;
let shortcutError = null;
let locked = true;
let asked = 0;
const waiting = new Map();

function createQuick() {
  quickWin = new BrowserWindow({
    width: 640, height: 120, show: false, frame: false, resizable: false, movable: true, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, ...(process.platform === 'darwin' && { type: 'panel' }),
    backgroundColor: backgroundFor(prefs.theme || (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')),
    webPreferences: { preload: path.join(here, 'quick-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  quickWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  quickWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  quickWin.webContents.on('will-navigate', (e) => e.preventDefault());
  revive(quickWin);
  quickWin.on('blur', () => quickWin.hide());
  quickWin.on('closed', () => { quickWin = null; });
  opened('quick search', quickWin);
  quickWin.loadURL(`${ORIGIN}/quick.html`);
}
function toggleQuick() {
  if (!quickWin) return;
  if (quickWin.isVisible()) { quickWin.hide(); return; }
  const { workArea: a } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  quickWin.setPosition(Math.round(a.x + (a.width - 640) / 2), Math.round(a.y + a.height * 0.2));
  quickWin.show();
  quickWin.webContents.send('quick-show');
}

function ask(what) {
  if (!win || locked) return { locked: true };
  return new Promise((resolve) => {
    const n = ++asked;
    const done = (answer) => { clearTimeout(timer); waiting.delete(n); resolve(answer); };
    const timer = setTimeout(() => done({ locked: true }), 4000);
    waiting.set(n, done);
    win.webContents.send('quick', n, what);
  });
}
const fromQuick = (e) => e.sender === quickWin?.webContents;
const fromPage = (e) => e.sender === win?.webContents;
ipcMain.on('quick-answer', (e, n, answer) => { if (fromPage(e)) waiting.get(n)?.(answer); });
ipcMain.handle('quick-ask', async (e, what) => {
  if (!fromQuick(e)) return { error: 'No.' };
  const answer = await ask(what);
  if (what.type === 'site' && answer.url) openOutside(answer.url);
  if (what.type === 'open' && !answer.error && !answer.locked) showWindow();
  return answer;
});
ipcMain.on('quick-height', (e, n) => { if (fromQuick(e) && n > 0) quickWin.setSize(640, Math.min(620, Math.ceil(n))); });
ipcMain.on('quick-hide', (e) => { if (fromQuick(e)) quickWin.hide(); });
ipcMain.on('quick-unlock', (e) => { if (fromQuick(e)) { quickWin.hide(); showWindow(); } });
ipcMain.on('locked', (e, now) => { if (fromPage(e)) { locked = Boolean(now); drawTray(); } });

const shortcut = () => (SHORTCUTS.some(([id]) => id === prefs.shortcut) ? prefs.shortcut : SHORTCUTS[0][0]);
function setShortcut() {
  globalShortcut.unregisterAll();
  shortcutError = null;
  if (shortcut() !== 'off' && !globalShortcut.register(shortcut(), toggleQuick)) {
    shortcutError = 'Another app is using that shortcut. Pick a different one.';
  }
  drawTray();
}
const macState = () => ({ shortcut: shortcut(), shortcuts: SHORTCUTS, shortcutError, tray: prefs.tray !== false });

// menu bar
let tray = null;
function setTray() {
  if (prefs.tray === false) { tray?.destroy(); tray = null; return; }
  if (!tray) {
    tray = new Tray(path.join(here, 'trayTemplate.png'));
    tray.setToolTip('NightLatch');
  }
  drawTray();
}
function drawTray() {
  tray?.setContextMenu(Menu.buildFromTemplate([
    { label: 'Quick search', click: () => setTimeout(toggleQuick, 80), ...(shortcut() !== 'off' && !shortcutError && { accelerator: shortcut(), registerAccelerator: false }) },
    { label: 'Open NightLatch', click: showWindow },
    { type: 'separator' },
    { label: 'Copy a new password', enabled: !locked, click: () => ask({ type: 'password' }) },
    { label: locked ? 'Locked' : 'Lock now', enabled: !locked, click: () => send('lock') },
    { type: 'separator' },
    { label: 'Check for updates', click: () => sendTo('update') },
    { label: 'Quit NightLatch', click: () => app.quit() },
  ]));
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [
      { role: 'about' }, { label: 'Check for updates', click: () => sendTo('update') }, { type: 'separator' },
      { label: 'Lock vault', accelerator: 'CmdOrCtrl+L', click: () => send('lock') },
      { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ] },
    { label: 'File', submenu: [
      { label: 'New login', accelerator: 'CmdOrCtrl+N', click: () => sendTo('new') },
      { label: 'Quick search', click: toggleQuick },
      { label: 'Open in browser', click: async () => {
        const r = await setWeb(true);
        send('status');
        if (r.web) openOutside(r.web); else dialog.showErrorBox('Could not start the browser version', r.error);
      } },
      { type: 'separator' }, { role: 'close' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ]));
}

app.whenReady().then(() => {
  if (renamed) return;
  protocol.handle('nightlatch', (req) => (new URL(req.url).host === 'app' ? api(req) : new Response(null, { status: 404 })));
  const ses = session.defaultSession;
  // own files only
  ses.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(nightlatch|devtools|blob):/.test(d.url) }));
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionRequestHandler((_wc, name, done) => done(name === 'clipboard-sanitized-write'));

  buildMenu();
  if (prefs.web) setWeb(true);
  createWindow();
  // extras, none of them should stop the app from opening
  for (const start of [createQuick, setTray, setShortcut]) {
    try { start(); } catch (e) { console.error(start.name, e.message); }
  }
  for (const e of ['lock-screen', 'suspend']) powerMonitor.on(e, () => send('lock-now'));
  app.on('activate', showWindow);
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { quitting = true; wipe(); });
