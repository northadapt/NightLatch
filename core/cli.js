#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi, vaultDir } from './api.js';
import { serve, PORT } from './server.js';
import { ROOT, applySource, createUpdater, readJson, sourceBlocked } from './update.js';

const stop = (why) => { console.error(why); process.exit(1); };
const port = process.env.PORT ? Number(process.env.PORT) : PORT;
if (!Number.isInteger(port) || port < 1024 || port > 65535) stop(`PORT has to be a whole number from 1024 to 65535, not "${process.env.PORT}".`);
if (await stat(vaultDir()).then((s) => !s.isDirectory(), () => false)) stop(`The vault folder is set to ${vaultDir()}, but that is a file. Point NIGHTLATCH_DIR at a folder.`);
let site;

const updater = createUpdater({
  version: (await readJson(path.join(ROOT, 'package.json'))).version,
  repo: (await readJson(path.join(ROOT, 'public', 'project.json'))).repo,
  asset: 'Nightlatch-browser.tar.gz',
  blocked: () => sourceBlocked(),
  apply: (file, version) => applySource(file, version),
  restart: async () => {
    await site.close();
    const next = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--no-open'], { stdio: 'inherit' });
    for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => next.kill(s));
    next.on('exit', (code) => process.exit(code ?? 0));
  },
});

try {
  // NIGHTLATCH_COPY=/some/folder keeps a second copy of the backup there
  const copy = process.env.NIGHTLATCH_COPY && path.resolve(process.env.NIGHTLATCH_COPY);
  site = await serve(createApi({ updater, copyTo: () => copy || null }), port);
  console.log(`\n  NightLatch ${updater.state().version} is running at ${site.url}\n  Vault folder: ${vaultDir()}\n  Press Ctrl+C to stop.\n`);
  if (process.platform === 'darwin' && !process.argv.includes('--no-open')) spawn('open', [site.url], { stdio: 'ignore' });
} catch (e) {
  stop(e.code === 'EADDRINUSE'
    ? `Port ${port} is busy. NightLatch may already be running at http://localhost:${port}, or pick another port: PORT=7444 npm start`
    : e.code === 'EACCES' ? `This computer will not let NightLatch use port ${port}. Pick another one: PORT=7444 npm start` : e.message);
}
