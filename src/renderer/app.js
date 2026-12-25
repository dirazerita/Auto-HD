'use strict';
/* global autohd */
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const state = {
  settings: null,
  info: null,
  items: [], // { id, path, name, info, thumb, status, percent, text, output, check }
  processing: false,
  preview: { item: null, at: null },
};

const PRESETS = {
  standar: { upscaler: 'fast', denoise: 'light', deblock: true, sharpen: 'medium', color: 'natural', deband: true, stabilize: false, fps: 'keep', audio: 'normalize', quality: 'high', resolution: 1080, format: 'tiktok' },
  maksimal: { upscaler: 'ai-fast', denoise: 'medium', deblock: true, sharpen: 'light', color: 'natural', deband: true, stabilize: false, fps: 'keep', audio: 'normalize', quality: 'high', resolution: 1080, format: 'tiktok' },
  kilat: { upscaler: 'fast', denoise: 'off', deblock: false, sharpen: 'light', color: 'off', deband: false, stabilize: false, fps: 'keep', audio: 'keep', quality: 'balanced', resolution: 1080, format: 'tiktok' },
};

let uid = 0;
const fmtTime = (s) => {
  s = Math.round(s || 0);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
};
const baseName = (p) => p.split(/[\\/]/).pop();
const fmtEta = (sec) => {
  if (sec == null || !isFinite(sec)) return '';
  if (sec < 60) return 'sisa < 1 menit';
  if (sec < 5400) return `sisa ±${Math.round(sec / 60)} menit`;
  return `sisa ±${(sec / 3600).toFixed(1).replace('.', ',')} jam`;
};

function toast(msg, ms = 3500) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------- pengaturan ----------
function renderSettings() {
  const s = state.settings;
  for (const seg of $$('.seg[data-key]')) {
    const key = seg.dataset.key;
    for (const b of seg.querySelectorAll('button')) b.classList.toggle('on', String(s[key]) === b.dataset.v);
  }
  for (const e of $$('.engines .engine')) {
    e.classList.toggle('on', s.upscaler === e.dataset.v);
    if (e.dataset.v !== 'fast') e.disabled = !state.info.aiAvailable;
  }
  for (const c of $$('input[type=checkbox][data-key]')) c.checked = !!s[c.dataset.key];
  $('#ai-missing').classList.toggle('hidden', !!state.info.aiAvailable);
  const aiOn = s.upscaler !== 'fast';
  $('#ai-fallback-row').classList.toggle('hidden', !aiOn);
  if (aiOn) checkGpu();
  else $('#ai-gpu').classList.add('hidden');
  $('#field-fit').querySelector('.seg').classList.toggle('disabled', s.format === 'keep');
  $('#outdir-text').textContent = s.outputDir || 'Folder "Auto-HD" di samping video asli';
  $('#outdir-text').title = s.outputDir || '';
  $('#btn-outdir-reset').classList.toggle('hidden', !s.outputDir);
  renderQueueMeta();
}

let gpuInfo = null;
async function checkGpu() {
  const el = $('#ai-gpu');
  el.classList.remove('hidden');
  if (gpuInfo) { showGpu(); return; }
  el.textContent = 'Mengecek GPU...';
  el.classList.remove('warn');
  try { gpuInfo = await autohd.checkAi(); } catch (e) { gpuInfo = { ok: false, message: cleanErr(e) }; }
  showGpu();
}
function showGpu() {
  const el = $('#ai-gpu');
  if (state.settings.upscaler === 'fast') { el.classList.add('hidden'); return; }
  const slow = !gpuInfo.ok || gpuInfo.software || (gpuInfo.chosen && gpuInfo.chosen.kind !== 'discrete');
  el.textContent = gpuInfo.message + (slow ? ' Mode Cepat jauh lebih cepat di komputer ini.' : '');
  el.classList.toggle('warn', slow);
}

async function setSetting(patch) {
  state.settings = await autohd.setSettings(Object.assign({}, state.settings, patch));
  renderSettings();
}

function bindSettings() {
  for (const seg of $$('.seg[data-key]')) {
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || state.processing) return;
      const key = seg.dataset.key;
      const v = ['resolution', 'concurrency'].includes(key) ? Number(b.dataset.v) : b.dataset.v;
      setSetting({ [key]: v });
    });
  }
  $('.engines').addEventListener('click', (e) => {
    const b = e.target.closest('.engine');
    if (!b || b.disabled || state.processing) return;
    setSetting({ upscaler: b.dataset.v });
  });
  for (const c of $$('input[type=checkbox][data-key]')) {
    c.addEventListener('change', () => { if (state.processing) { c.checked = !c.checked; return; } setSetting({ [c.dataset.key]: c.checked }); });
  }
  for (const p of $$('.preset')) {
    p.addEventListener('click', () => {
      if (state.processing) return;
      const patch = Object.assign({}, PRESETS[p.dataset.preset]);
      if (patch.upscaler !== 'fast' && !state.info.aiAvailable) {
        patch.upscaler = 'fast';
        patch.sharpen = 'strong';
        toast('Mesin AI tidak tersedia, jadi dipakai mode Cepat dengan ketajaman kuat.');
      }
      setSetting(patch);
      toast(`Pilihan "${p.querySelector('b').textContent}" dipakai.`);
    });
  }
  $('#btn-outdir').addEventListener('click', async () => {
    const d = await autohd.chooseOutputDir();
    if (d) setSetting({ outputDir: d });
  });
  $('#btn-outdir-reset').addEventListener('click', () => setSetting({ outputDir: '' }));
}

// ---------- antrean ----------
function targetLabel(info) {
  const s = state.settings;
  const res = Number(s.resolution);
  const even = (n) => Math.round(n / 2) * 2;
  let W; let H;
  const ratios = { tiktok: [9, 16], landscape: [16, 9], square: [1, 1] };
  const r = ratios[s.format];
  if (r) {
    if (r[0] <= r[1]) { W = res; H = even((res * r[1]) / r[0]); } else { W = even((res * r[0]) / r[1]); H = res; }
  } else if (info.width <= info.height) { W = res; H = even((res * info.height) / info.width); } else { W = even((res * info.width) / info.height); H = res; }
  return `${W}x${H}`;
}

async function addPaths(paths) {
  const known = new Set(state.items.map((i) => i.path));
  const fresh = paths.filter((p) => p && !known.has(p));
  if (!fresh.length) {
    if (paths.length) toast('Video itu sudah ada di antrean.');
    return;
  }
  for (const p of fresh) {
    const item = { id: `v${++uid}`, path: p, name: baseName(p), info: null, thumb: null, status: 'loading', percent: 0, text: 'Membaca video...' };
    state.items.push(item);
    renderItem(item, true);
  }
  renderQueueMeta();
  for (const item of state.items.filter((i) => i.status === 'loading')) {
    try {
      const r = await autohd.inspect(item.path);
      item.info = r.info;
      item.thumb = r.thumb;
      item.status = 'ready';
      item.text = '';
    } catch (e) {
      item.status = 'error';
      item.text = cleanErr(e);
    }
    renderItem(item);
    renderQueueMeta();
  }
}

function cleanErr(e) {
  const m = (e && e.message) || String(e);
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

function renderItem(item, isNew) {
  let li = document.getElementById(item.id);
  if (!li) {
    li = document.createElement('li');
    li.id = item.id;
    li.innerHTML = `
      <div class="thumb"></div>
      <div class="body">
        <div class="name"></div>
        <div class="meta"></div>
        <div class="bar hidden"><div class="bar-fill"></div></div>
        <div class="status-line"></div>
      </div>
      <div class="acts"></div>`;
    $('#queue').appendChild(li);
    if (isNew) li.scrollIntoView({ block: 'nearest' });
  }
  li.className = `job status-${item.status}`;
  const thumb = li.querySelector('.thumb');
  if (item.thumb && !thumb.querySelector('img')) {
    const img = document.createElement('img');
    img.src = item.thumb;
    thumb.appendChild(img);
  }
  li.querySelector('.name').textContent = item.name;
  li.querySelector('.name').title = item.path;
  const meta = li.querySelector('.meta');
  if (item.info) {
    const i = item.info;
    const low = Math.min(i.width, i.height) < 1080;
    meta.innerHTML = '';
    const src = document.createElement('span');
    src.className = low ? 'low' : '';
    src.textContent = `${i.width}x${i.height}`;
    meta.append(src, document.createTextNode(` · ${fmtTime(i.duration)} · ${Math.round(i.fps)} fps → `));
    const tgt = document.createElement('b');
    tgt.textContent = targetLabel(i);
    meta.append(tgt);
  } else {
    meta.textContent = '';
  }
  const bar = li.querySelector('.bar');
  bar.classList.toggle('hidden', item.status !== 'running');
  bar.querySelector('.bar-fill').style.width = `${item.percent || 0}%`;

  const sl = li.querySelector('.status-line');
  sl.innerHTML = '';
  const chipText = { loading: 'Membaca', ready: 'Siap', queued: 'Antre', running: `${Math.floor(item.percent || 0)}%`, done: 'Selesai', error: 'Gagal', cancelled: 'Dibatalkan' }[item.status];
  const chip = document.createElement('span');
  chip.className = `chip ${item.status}`;
  chip.textContent = chipText;
  sl.appendChild(chip);
  if (item.status === 'running' && item.notice) {
    const n = document.createElement('span');
    n.className = 'notice';
    n.textContent = `${item.notice}. Dipakai mode Cepat.`;
    sl.appendChild(n);
  }
  if (item.status === 'done' && item.fallbackReason) {
    const n = document.createElement('span');
    n.className = 'notice';
    n.textContent = `Mode Cepat dipakai: ${item.fallbackReason}.`;
    sl.appendChild(n);
  } else if (item.status === 'done' && item.engineUsed && item.engineUsed !== 'fast') {
    const n = document.createElement('span');
    n.textContent = `AI${item.gpu ? ` (${item.gpu})` : ''} · ${fmtTime(item.seconds)}`;
    sl.appendChild(n);
  } else if (item.status === 'done' && item.seconds) {
    const n = document.createElement('span');
    n.textContent = `Selesai dalam ${fmtTime(item.seconds)}`;
    sl.appendChild(n);
  }
  if (item.status === 'done' && item.check) {
    const c = document.createElement('span');
    c.className = 'checks';
    for (const x of item.check.items) {
      const s = document.createElement('span');
      s.className = x.ok ? 'ok' : 'bad';
      s.textContent = `${x.ok ? '✓' : '!'} ${x.text}`;
      c.appendChild(s);
    }
    sl.appendChild(c);
  } else if (item.text) {
    const t = document.createElement('span');
    const eta = item.status === 'running' ? fmtEta(item.eta) : '';
    t.textContent = eta ? `${item.text} · ${eta}` : item.text;
    sl.appendChild(t);
  }

  const acts = li.querySelector('.acts');
  acts.innerHTML = '';
  const btn = (label, fn, cls = 'btn small ghost') => {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = label;
    b.addEventListener('click', fn);
    acts.appendChild(b);
  };
  if (item.status === 'done') {
    btn('Putar', () => autohd.openPath(item.output));
    btn('Buka folder', () => autohd.showItem(item.output));
  }
  if (['ready', 'done', 'cancelled', 'error'].includes(item.status) && item.info && !state.processing) btn('Pratinjau', () => openPreview(item));
  if (item.status === 'running' || item.status === 'queued') btn('Batal', () => autohd.cancel(item.id));
  if (!['running', 'queued'].includes(item.status)) btn('✕', () => removeItem(item));
}

function removeItem(item) {
  state.items = state.items.filter((i) => i !== item);
  const li = document.getElementById(item.id);
  if (li) li.remove();
  renderQueueMeta();
}

function renderQueueMeta() {
  const n = state.items.length;
  $('#queue-count').textContent = n;
  const ready = state.items.filter((i) => ['ready', 'cancelled', 'error'].includes(i.status) && i.info);
  const done = state.items.filter((i) => i.status === 'done').length;
  $('#btn-start').disabled = state.processing || ready.length === 0;
  $('#btn-start').textContent = ready.length ? `Jadikan HD (${ready.length} video)` : 'Jadikan HD';
  $('#btn-stop').classList.toggle('hidden', !state.processing);
  $('#btn-clear-all').disabled = state.processing || n === 0;
  $('#btn-clear-done').disabled = done === 0;
  $('#btn-preview-first').disabled = state.processing || !state.items.some((i) => i.info);
  $('#dropzone').classList.toggle('compact', n > 0);
  $('#top-stats').textContent = n ? `${n} video · ${done} selesai` : 'Belum ada video';
  for (const it of state.items) {
    const li = document.getElementById(it.id);
    if (li && it.info) {
      const b = li.querySelector('.meta b');
      if (b) b.textContent = targetLabel(it.info);
    }
  }
  const batch = state.items.filter((i) => i.inBatch);
  if (state.processing && batch.length) {
    const sum = batch.reduce((a, i) => a + (i.status === 'running' ? i.percent : ['done', 'error', 'cancelled'].includes(i.status) ? 100 : 0), 0);
    const fin = batch.filter((i) => ['done', 'error', 'cancelled'].includes(i.status)).length;
    $('#overall-bar').style.width = `${sum / batch.length}%`;
    $('#overall-text').textContent = `Memproses ${Math.min(fin + 1, batch.length)} dari ${batch.length} video`;
  }
}

async function startBatch() {
  const items = state.items.filter((i) => ['ready', 'cancelled', 'error'].includes(i.status) && i.info);
  if (!items.length) return;
  state.processing = true;
  for (const i of state.items) i.inBatch = false;
  for (const i of items) { i.inBatch = true; i.status = 'queued'; i.percent = 0; i.text = 'Menunggu giliran'; renderItem(i); }
  $('#settings').classList.add('locked');
  renderQueueMeta();
  await autohd.start(items.map((i) => ({ id: i.id, path: i.path })), state.settings);
}

autohd.onJob((d) => {
  const item = state.items.find((i) => i.id === d.id);
  if (!item) return;
  item.status = d.status;
  item.percent = d.percent || 0;
  item.text = d.text || '';
  item.eta = d.eta;
  if (d.notice) item.notice = d.notice;
  if (d.status === 'queued') { item.notice = null; item.fallbackReason = null; item.engineUsed = null; }
  if (d.output) item.output = d.output;
  if (d.check) item.check = d.check;
  if (d.status === 'done') { item.engineUsed = d.engineUsed; item.fallbackReason = d.fallbackReason; item.gpu = d.gpu; item.seconds = d.seconds; item.notice = null; }
  renderItem(item);
  renderQueueMeta();
});

autohd.onBatchFinished((d) => {
  state.processing = false;
  $('#settings').classList.remove('locked');
  $('#overall-bar').style.width = '100%';
  $('#overall-text').textContent = `Selesai: ${d.done} video jadi HD${d.failed ? `, ${d.failed} gagal` : ''}.`;
  for (const i of state.items) renderItem(i);
  renderQueueMeta();
  toast(`Selesai: ${d.done} video siap upload.`, 5000);
});

// ---------- pratinjau sebelum/sesudah ----------
async function openPreview(item) {
  state.preview.item = item;
  const m = $('#preview-modal');
  m.classList.add('open');
  m.setAttribute('aria-hidden', 'false');
  $('#preview-time').value = 40;
  setDivider(0.5);
  await refreshPreview();
}

async function refreshPreview() {
  const item = state.preview.item;
  if (!item) return;
  const at = (Number($('#preview-time').value) / 100) * (item.info.duration || 0);
  $('#preview-loading').classList.remove('hidden');
  $('#preview-loading').textContent = state.settings.upscaler === 'fast' ? 'Membuat pratinjau...' : 'AI sedang memperjelas satu frame...';
  $('#preview-sub').textContent = `${item.name} · detik ${at.toFixed(1)} · ${targetLabel(item.info)}`;
  try {
    const r = await autohd.preview(item.path, state.settings, at);
    if (state.preview.item !== item) return;
    $('#compare img.before').src = r.before;
    $('#compare img.after').src = r.after;
    $('#preview-loading').classList.add('hidden');
  } catch (e) {
    $('#preview-loading').textContent = cleanErr(e);
  }
}

function setDivider(frac) {
  frac = Math.max(0, Math.min(1, frac));
  $('#after-wrap').style.clipPath = `inset(0 0 0 ${frac * 100}%)`;
  $('#divider').style.left = `${frac * 100}%`;
}

function bindPreview() {
  const cmp = $('#compare');
  let drag = false;
  const move = (e) => {
    const r = cmp.getBoundingClientRect();
    setDivider((e.clientX - r.left) / r.width);
  };
  cmp.addEventListener('mousedown', (e) => { drag = true; move(e); });
  window.addEventListener('mousemove', (e) => { if (drag) move(e); });
  window.addEventListener('mouseup', () => { drag = false; });
  $('#preview-close').addEventListener('click', () => {
    $('#preview-modal').classList.remove('open');
    $('#preview-modal').setAttribute('aria-hidden', 'true');
    state.preview.item = null;
  });
  $('#preview-refresh').addEventListener('click', refreshPreview);
  $('#preview-time').addEventListener('change', refreshPreview);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#preview-close').click(); });
}

// ---------- tarik dan lepas ----------
function bindDrop() {
  const dz = $('#dropzone');
  ['dragenter', 'dragover'].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); if (ev === 'drop' || e.target === document.documentElement) dz.classList.remove('over'); }));
  document.addEventListener('drop', async (e) => {
    const paths = [...(e.dataTransfer.files || [])].map((f) => autohd.pathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    const vids = await autohd.expandPaths(paths);
    if (!vids.length) { toast('Tidak ada file video di yang diseret.'); return; }
    addPaths(vids);
  });
}

async function init() {
  state.info = await autohd.info();
  state.settings = await autohd.getSettings();
  if (!state.info.aiAvailable && state.settings.upscaler !== 'fast') state.settings = await autohd.setSettings(Object.assign({}, state.settings, { upscaler: 'fast' }));
  $('#app-version').textContent = `v${state.info.version}`;
  bindSettings();
  bindPreview();
  bindDrop();
  renderSettings();
  $('#btn-add-files').addEventListener('click', async () => addPaths(await autohd.addFiles()));
  $('#btn-add-folder').addEventListener('click', async () => {
    const v = await autohd.addFolder();
    if (!v.length) toast('Folder itu tidak berisi video.');
    addPaths(v);
  });
  $('#btn-start').addEventListener('click', startBatch);
  $('#btn-stop').addEventListener('click', () => autohd.cancel());
  $('#btn-clear-all').addEventListener('click', () => { for (const i of [...state.items]) removeItem(i); });
  $('#btn-clear-done').addEventListener('click', () => { for (const i of state.items.filter((x) => x.status === 'done')) removeItem(i); });
  $('#btn-preview-first').addEventListener('click', () => { const it = state.items.find((i) => i.info); if (it) openPreview(it); });
  $('#brand-link').addEventListener('click', (e) => { e.preventDefault(); autohd.openBrand(); });
  autohd.onSmokeAdd((paths) => addPaths(paths));
}

init();
