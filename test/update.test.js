import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as u from '../core/update.js';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'nlu-'));
const sha = (b) => createHash('sha256').update(b).digest('hex');

test('only a higher version counts as an update', () => {
  assert.ok(u.isNewer('v0.10.0', '0.9.9')); assert.ok(u.isNewer('1.0.0', '0.99.0'));
  for (const [a, b] of [['0.3.0', '0.3.0'], ['0.2.9', '0.3.0'], ['junk', '0.1.0'], ['1.0.0-beta', '0.1.0']]) assert.ok(!u.isNewer(a, b));
});

function github({ tag = 'v9.0.0', body = Buffer.from('new app'), sums } = {}) {
  const asked = [];
  const get = async (url) => {
    asked.push(url);
    if (url.endsWith('/releases/latest')) return new Response(JSON.stringify({ tag_name: tag }));
    if (url.endsWith('SHA256SUMS.txt')) return new Response(sums ?? `${sha(body)}  a.zip\n${'0'.repeat(64)}  b.zip\n`);
    if (url.endsWith('/a.zip')) return new Response(body);
    return new Response('', { status: 404 });
  };
  return { get, asked };
}
function updater(gh, more = {}) {
  const log = [];
  const it = u.createUpdater({ version: '0.3.0', repo: 'me/nightlatch', asset: 'a.zip', get: gh.get, apply: async (f, v) => log.push([(await readFile(f)).toString(), v]), restart: () => log.push('restart'), ...more });
  return { it, log };
}

test('checking looks but does not download', async () => {
  const gh = github(); const { it, log } = updater(gh);
  await it.check();
  assert.equal(it.state().latest, '9.0.0'); assert.ok(it.state().newer); assert.equal(it.state().phase, 'idle');
  assert.deepEqual(gh.asked, ['https://api.github.com/repos/me/nightlatch/releases/latest']); assert.equal(log.length, 0);
});

test('installs a matching download, then restarts', async () => {
  const { it, log } = updater(github());
  await it.install();
  assert.equal(it.state().phase, 'restarting');
  await new Promise((r) => setTimeout(r, 1300));
  assert.deepEqual(log, [['new app', '9.0.0'], 'restart']);
});

test('refuses downloads that do not match, downgrades and odd versions', async () => {
  for (const [gh, phase] of [[github({ sums: `${'1'.repeat(64)}  a.zip` }), 'error'], [github({ sums: '' }), 'error'], [github({ tag: 'v0.1.0' }), 'idle'], [github({ tag: 'v9.0.0/../../evil' }), 'error']]) {
    const { it, log } = updater(gh);
    await it.install();
    assert.equal(it.state().phase, phase); assert.equal(log.length, 0);
  }
  const unlinked = updater(github(), { repo: '' }); await unlinked.it.check(); assert.match(unlinked.it.state().error, /not linked/);
  const offline = updater({ get: async () => { throw new Error('x'); } }); await offline.it.check(); assert.match(offline.it.state().error, /reach GitHub/);
});

test('falls back to the releases page when the API says no', async () => {
  const gh = github();
  const page = (to) => async (url, o) => {
    if (url.startsWith('https://api.github.com/')) return new Response('', { status: 403 });
    if (url === 'https://github.com/me/nightlatch/releases/latest') { assert.equal(o.redirect, 'manual'); return new Response(null, { status: 302, headers: to ? { location: to } : {} }); }
    return gh.get(url);
  };
  const ok = updater({ get: page('https://github.com/me/nightlatch/releases/tag/v9.0.0') });
  await ok.it.install();
  assert.equal(ok.it.state().phase, 'restarting'); assert.equal(ok.log[0][1], '9.0.0');
  await new Promise((r) => setTimeout(r, 1300));
  for (const to of [null, 'https://github.com/me/nightlatch/releases', 'https://evil.example/releases/tag/v9.0.0/../x']) {
    const none = updater({ get: page(to) }); await none.it.check();
    assert.match(none.it.state().error || '', /busy/);
  }
});

async function folders(version, extra = {}) {
  const root = await tmp(), src = await tmp();
  await mkdir(path.join(root, 'core')); await writeFile(path.join(root, 'core/a.js'), 'old'); await writeFile(path.join(root, 'package.json'), '{"old":1}'); await writeFile(path.join(root, 'mine.txt'), 'keep');
  await mkdir(path.join(src, 'nightlatch/core'), { recursive: true }); await writeFile(path.join(src, 'nightlatch/core/a.js'), 'new');
  await writeFile(path.join(src, 'nightlatch/package.json'), JSON.stringify({ name: 'nightlatch', version, ...extra })); await writeFile(path.join(src, 'nightlatch/added.txt'), 'x');
  const file = path.join(src, 'n.tar.gz'); await u.run('tar', ['-czf', file, '-C', src, 'nightlatch']);
  return { root, file };
}
test('browser version swaps its files and leaves others alone', async () => {
  const { root, file } = await folders('9.0.0');
  await u.applySource(file, '9.0.0', root);
  assert.equal(await readFile(path.join(root, 'core/a.js'), 'utf8'), 'new'); assert.equal(await readFile(path.join(root, 'mine.txt'), 'utf8'), 'keep');
  assert.deepEqual((await readdir(root)).sort(), ['added.txt', 'core', 'mine.txt', 'package.json']);
  const bad = await folders('8.0.0');
  await assert.rejects(u.applySource(bad.file, '9.0.0', bad.root), /not the version/);
  assert.equal(await readFile(path.join(bad.root, 'core/a.js'), 'utf8'), 'old'); assert.deepEqual((await readdir(bad.root)).sort(), ['core', 'mine.txt', 'package.json']);
  await mkdir(path.join(root, '.git')); assert.match(await u.sourceBlocked(root), /git pull/);
});

test('Mac app checks the new copy and restores the old one if the swap fails', async () => {
  const fake = ({ version = '9.0.0', team = ['not set', 'not set'], bad = false, failSwap = false } = {}) => {
    const calls = [];
    return { calls, exec: async (cmd, args) => {
      const c = path.basename(cmd), isNew = args.at(-1).includes('/out/');
      calls.push([c, ...args]);
      if (c === 'codesign' && args[0] === '--verify' && bad) throw new Error('bad');
      if (c === 'codesign' && args[0] === '-dv') return { stderr: `TeamIdentifier=${team[isNew ? 1 : 0]}\n` };
      if (c === 'plutil') return { stdout: args[1] === 'CFBundleIdentifier' ? 'id\n' : `${version}\n` };
      if (c === 'mv' && failSwap && args[0].endsWith('-new.app')) throw new Error('denied');
      return { stdout: '', stderr: '' };
    } };
  };
  const dir = await tmp(); await mkdir(path.join(dir, 'out/NightLatch.app'), { recursive: true });
  const go = (f) => u.applyApp(path.join(dir, 'a.zip'), '9.0.0', '/Applications/NightLatch.app', f.exec);
  const good = fake(); await go(good);
  assert.deepEqual(good.calls.filter(([c]) => c === 'mv').map((c) => c.slice(1)), [['/Applications/NightLatch.app', '/Applications/.nightlatch-old.app'], ['/Applications/.nightlatch-new.app', '/Applications/NightLatch.app']]);
  for (const [o, msg] of [[{ bad: true }, /damaged/], [{ version: '8.0.0' }, /not the version/], [{ team: ['ABC', 'XYZ'] }, /someone else/], [{ team: ['ABC', 'not set'] }, /someone else/]]) {
    const f = fake(o); await assert.rejects(go(f), msg); assert.ok(!f.calls.some(([c]) => c === 'mv'));
  }
  await go(fake({ team: ['not set', 'ABC'] }));
  const stuck = fake({ failSwap: true }); await assert.rejects(go(stuck), /Terminal command/);
  assert.deepEqual(stuck.calls.filter(([c]) => c === 'mv').at(-1).slice(1), ['/Applications/.nightlatch-old.app', '/Applications/NightLatch.app']);
  assert.match(u.appBlocked('/Volumes/NightLatch/NightLatch.app'), /Applications/); assert.equal(u.appBlocked('/Applications/NightLatch.app'), null);
});

test('the old file name is fixed once, and only when it needs it', async () => {
  const dir = await tmp(), at = (n) => path.join(dir, n);
  await mkdir(at('Nightlatch.app'));
  assert.equal(u.fixName(at('Nightlatch.app'), fs), at('NightLatch.app')); assert.deepEqual(await readdir(dir), ['NightLatch.app']);
  assert.equal(u.fixName(at('Nightlatch.app'), fs), null); assert.equal(u.fixName(at('NightLatch.app'), fs), null);
  await mkdir(at('My passwords.app')); assert.equal(u.fixName(at('My passwords.app'), fs), null);
  assert.equal(u.fixName(at('Nightlatch.app'), { readdirSync: () => ['Nightlatch.app'], renameSync: () => { throw new Error('read only'); } }), null);
});

test('donation details are well formed', async () => {
  const p = JSON.parse(await readFile(new URL('../public/project.json', import.meta.url), 'utf8'));
  assert.match(p.kofi, /^\w*$/, 'kofi is just the name, not the whole link');
  assert.match(p.repo, /^([\w.-]+\/[\w.-]+)?$/, 'repo looks like name/nightlatch');
  for (const c of p.crypto) { assert.ok(c.name && c.address, 'each coin needs a name and an address'); assert.equal(c.address, c.address.trim()); }
});
