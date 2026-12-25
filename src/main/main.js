'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, powerSaveBlocker, Notification, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const core = require('../core/job');
const { normalizeOptions, DEFAULTS } = require('../core/presets');
const { aiExePath } = require('../core/binaries');
const { availableFilters } = require('../core/runner');

const BRAND = 'Dibuat Oleh : Harindra Darmawan. Powered By Vibetool.Id';
const BRAND_URL = 'https://vibetool.id';
const SMOKE = process.env.AUTOHD_SMOKE || '';

let win = null;
const jobs = new Map(); // id -> { id, input, status, controller }
let pending = [];
let running = 0;
let batchOpts = normalizeOptions({});
let psbId = null;
let batchStats = { done: 0, failed: 0 };

if (SMOKE) app.setPath('userData', path.join(SMOKE, 'userdata'));
else if (!app.requestSingleInstanceLock()) app.quit();

function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json');
}
function loadSettings() {
  try { return normalizeOptions(JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))); } catch (_) { return normalizeOptions({}); }
}
function saveSettings(s) {
  const n = normalizeOptions(s);
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(n, null, 2)); } catch (_) { /* abaikan */ }
  return n;
}

function createWindow() {
  const iconPath = path.join(__dirname, '..', 'renderer', 'assets', 'icon.png');
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    backgroundColor: '#0d1117',
    title: 'Auto HD',
    icon: fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (SMOKE) runSmoke();
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------- antrean proses ----------
function pump() {
  const ai = batchOpts.upscaler !== 'fast';
  const limit = ai ? 1 : batchOpts.concurrency;
  while (running < limit && pending.length) {
    const id = pending.shift();
    const job = jobs.get(id);
    if (!job || job.status !== 'queued') continue;
    runJob(job);
  }
  updateTaskbar();
  if (running === 0 && pending.length === 0) finishBatch();
}

async function runJob(job) {
  running++;
  job.status = 'running';
  job.controller = new AbortController();
  send('job:update', { id: job.id, status: 'running', percent: 0, text: 'Memulai...' });
  try {
    const output = core.outputPathFor(job.input, batchOpts);
    const res = await core.processVideo(job.input, batchOpts, {
      output,
      signal: job.controller.signal,
      onProgress: (p) => {
        job.percent = p.percent;
        if (p.notice) job.notice = p.notice;
        send('job:update', { id: job.id, status: 'running', percent: p.percent, text: p.text, eta: p.eta, notice: job.notice });
        updateTaskbar();
      },
    });
    job.status = 'done';
    batchStats.done++;
    send('job:update', { id: job.id, status: 'done', percent: 100, output: res.output, outInfo: res.outInfo, check: res.check, seconds: res.seconds, engineUsed: res.engineUsed, fallbackReason: res.fallbackReason, gpu: res.gpu });
  } catch (e) {
    if (e && e.cancelled) {
      job.status = 'cancelled';
      send('job:update', { id: job.id, status: 'cancelled', percent: 0, text: 'Dibatalkan' });
    } else {
      job.status = 'error';
      batchStats.failed++;
      send('job:update', { id: job.id, status: 'error', percent: 0, text: (e && e.message) || 'Gagal' });
    }
  } finally {
    running--;
    pump();
  }
}

function updateTaskbar() {
  if (!win || win.isDestroyed()) return;
  const active = [...jobs.values()].filter((j) => ['queued', 'running', 'done', 'error'].includes(j.status) && j.batch);
  if (running === 0 && pending.length === 0) { win.setProgressBar(-1); return; }
  const total = active.length || 1;
  const sum = active.reduce((a, j) => a + (j.status === 'running' ? (j.percent || 0) : (j.status === 'queued' ? 0 : 100)), 0);
  win.setProgressBar(sum / (total * 100));
}

function finishBatch() {
  if (psbId !== null) { powerSaveBlocker.stop(psbId); psbId = null; }
  const anyBatch = [...jobs.values()].some((j) => j.batch);
  if (!anyBatch) return;
  for (const j of jobs.values()) j.batch = false;
  send('batch:finished', { ...batchStats });
  if (Notification.isSupported() && win && !win.isFocused()) {
    new Notification({ title: 'Auto HD selesai', body: `${batchStats.done} video jadi HD${batchStats.failed ? `, ${batchStats.failed} gagal` : ''}.` }).show();
  }
  batchStats = { done: 0, failed: 0 };
}

// ---------- IPC ----------
function collectVideos(paths, depth = 0) {
  const out = [];
  for (const p of paths || []) {
    let st;
    try { st = fs.statSync(p); } catch (_) { continue; }
    if (st.isDirectory()) {
      if (depth > 2) continue;
      let names = [];
      try { names = fs.readdirSync(p); } catch (_) { continue; }
      out.push(...collectVideos(names.filter((n) => n !== 'Auto-HD').map((n) => path.join(p, n)), depth + 1));
    } else if (core.isVideoFile(p) && !/\.part\.mp4$/i.test(p)) {
      out.push(p);
    }
  }
  return out;
}

ipcMain.handle('app:info', async () => {
  const filters = await availableFilters();
  return {
    version: app.getVersion(),
    brand: BRAND,
    aiAvailable: !!(aiExePath() && fs.existsSync(aiExePath())),
    platform: process.platform,
    hasCas: filters.has('cas'),
    defaults: DEFAULTS,
  };
});

ipcMain.handle('ai:check', () => require('../core/ai').checkEngine());

ipcMain.handle('settings:get', () => loadSettings());
ipcMain.handle('settings:set', (_e, s) => saveSettings(s));

ipcMain.handle('dialog:addFiles', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Pilih video',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Video', extensions: core.VIDEO_EXT.map((e) => e.slice(1)) }],
  });
  return r.canceled ? [] : collectVideos(r.filePaths);
});

ipcMain.handle('dialog:addFolder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Pilih folder berisi video', properties: ['openDirectory'] });
  return r.canceled ? [] : collectVideos(r.filePaths);
});

ipcMain.handle('dialog:outputDir', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Pilih folder hasil', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('files:expand', (_e, paths) => collectVideos(Array.isArray(paths) ? paths : []));

ipcMain.handle('video:inspect', async (_e, file) => {
  const info = await core.probe(file);
  let thumb = null;
  try { thumb = await core.thumbnail(file, info); } catch (_) { /* thumbnail opsional */ }
  return { info, thumb };
});

let previewCtl = null;
ipcMain.handle('video:preview', async (_e, { file, opts, at }) => {
  if (previewCtl) previewCtl.abort();
  previewCtl = new AbortController();
  return core.preview(file, opts, at, { signal: previewCtl.signal });
});

ipcMain.handle('queue:start', (_e, { items, opts }) => {
  batchOpts = saveSettings(opts);
  for (const it of items || []) {
    if (!it || !it.id || !it.path) continue;
    const ex = jobs.get(it.id);
    if (ex && (ex.status === 'running' || ex.status === 'queued')) continue;
    jobs.set(it.id, { id: it.id, input: it.path, status: 'queued', percent: 0, batch: true });
    pending.push(it.id);
    send('job:update', { id: it.id, status: 'queued', percent: 0, text: 'Menunggu giliran' });
  }
  if (psbId === null && pending.length) psbId = powerSaveBlocker.start('prevent-app-suspension');
  pump();
  return true;
});

ipcMain.handle('queue:cancel', (_e, id) => {
  const list = id ? [jobs.get(id)].filter(Boolean) : [...jobs.values()];
  for (const j of list) {
    if (j.status === 'queued') {
      j.status = 'cancelled';
      pending = pending.filter((x) => x !== j.id);
      send('job:update', { id: j.id, status: 'cancelled', percent: 0, text: 'Dibatalkan' });
    } else if (j.status === 'running' && j.controller) {
      j.controller.abort();
    }
  }
  pump();
  return true;
});

ipcMain.handle('shell:showItem', (_e, p) => { if (p && fs.existsSync(p)) shell.showItemInFolder(p); });
ipcMain.handle('shell:openPath', (_e, p) => { if (p && fs.existsSync(p)) return shell.openPath(p); return 'not found'; });
ipcMain.handle('shell:openBrand', () => shell.openExternal(BRAND_URL));

// ---------- uji asap (dipakai CI): buka jendela, isi antrean, proses, simpan screenshot ----------
async function runSmoke() {
  const outDir = SMOKE;
  const result = { ok: false, steps: [] };
  const done = (code) => {
    fs.writeFileSync(path.join(outDir, 'smoke-result.json'), JSON.stringify(result, null, 2));
    app.exit(code);
  };
  const timer = setTimeout(() => { result.steps.push('timeout'); done(2); }, 420000);
  try {
    fs.mkdirSync(outDir, { recursive: true });
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    await sleep(800);
    const bodyText = await win.webContents.executeJavaScript('document.body.innerText');
    result.brandVisible = bodyText.includes(BRAND);
    result.aiAvailable = !!(aiExePath() && fs.existsSync(aiExePath()));
    result.aiPath = aiExePath();
    result.steps.push('loaded');
    console.log('[smoke] loaded, brand:', result.brandVisible, 'ai:', result.aiAvailable);
    const files = (process.env.AUTOHD_SMOKE_FILES || '').split(path.delimiter).filter(Boolean);
    if (files.length) {
      send('smoke:add', files);
      await waitFor(async () => (await win.webContents.executeJavaScript('document.querySelectorAll(".job .thumb img").length')) >= files.length, 90000);
      result.steps.push('queued');
      console.log('[smoke] queued');
      await sleep(300);
      await capture(path.join(outDir, 'screenshot-queue.png'));
      await win.webContents.executeJavaScript('document.getElementById("btn-preview-first") && document.getElementById("btn-preview-first").click()');
      await waitFor(async () => win.webContents.executeJavaScript('!!document.querySelector("#preview-modal.open img.after[src^=\'data:\']")'), 120000);
      await sleep(500);
      await capture(path.join(outDir, 'screenshot-preview.png'));
      await win.webContents.executeJavaScript('document.getElementById("preview-close").click()');
      result.steps.push('preview');
      console.log('[smoke] preview');
      await win.webContents.executeJavaScript('document.getElementById("btn-start").click()');
      await waitFor(async () => (await win.webContents.executeJavaScript('document.querySelectorAll(".job.status-done").length')) >= files.length, 200000);
      result.steps.push('processed');
      await sleep(500);
      await capture(path.join(outDir, 'screenshot-done.png'));
    } else {
      await capture(path.join(outDir, 'screenshot-empty.png'));
    }
    result.ok = result.brandVisible;
    clearTimeout(timer);
    done(result.ok ? 0 : 1);
  } catch (e) {
    result.error = String(e && e.stack || e);
    clearTimeout(timer);
    done(1);
  }
}

// Di layar virtual CI, capturePage kadang gagal sesaat (UnknownVizError). Screenshot hanya
// pelengkap uji, jadi dicoba ulang lalu dilewati tanpa menggagalkan uji.
async function capture(file) {
  for (let i = 0; i < 4; i++) {
    try {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(file, img.toPNG());
      return;
    } catch (e) {
      console.log('[smoke] screenshot gagal, coba lagi:', e.message);
      await sleep(1000);
    }
  }
  console.log('[smoke] screenshot dilewati:', path.basename(file));
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await sleep(250); }
  throw new Error('waitFor timeout');
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  for (const j of jobs.values()) if (j.controller) j.controller.abort();
  app.quit();
});
