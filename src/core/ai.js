'use strict';
// Pengecekan mesin AI: GPU mana yang ada, seberapa cepat, dan kapan lebih baik pindah ke mode Cepat.
const fs = require('fs');
const path = require('path');
const R = require('./runner');
const { ffmpegPath, aiExePath } = require('./binaries');

const SOFTWARE = /llvmpipe|lavapipe|swiftshader|software|basic render|microsoft direct3d|dozen|\bcpu\b/i;
const DISCRETE = /nvidia|geforce|rtx|gtx|quadro|tesla|radeon\s*(rx|pro|r9|r7|vii)|\barc\b|firepro/i;

/** Mengelompokkan GPU dari namanya: discrete (kartu grafis), integrated (bawaan prosesor), software. */
function classifyGpu(name) {
  if (SOFTWARE.test(name)) return 'software';
  if (DISCRETE.test(name)) return 'discrete';
  return 'integrated';
}

/** Membaca daftar GPU yang dicetak mesin ncnn, contoh: "[0 NVIDIA GeForce RTX 3060]  queueC=2[8] ..." */
function parseGpus(text) {
  const seen = new Map();
  const re = /^\[(\d+)\s+(.+?)\]\s+queue/gm;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const index = Number(m[1]);
    if (!seen.has(index)) seen.set(index, { index, name: m[2].trim(), kind: classifyGpu(m[2]) });
  }
  return [...seen.values()];
}

const RANK = { discrete: 3, integrated: 2, software: 1 };
function pickGpu(gpus) {
  if (!gpus.length) return null;
  return [...gpus].sort((a, b) => RANK[b.kind] - RANK[a.kind] || a.index - b.index)[0];
}

let engineCache = null;
let enginePending = null;

/**
 * Menjalankan mesin AI sekali pada gambar kecil untuk mengetahui GPU dan memastikan mesinnya jalan.
 * Hasilnya disimpan selama aplikasi terbuka.
 */
function checkEngine({ timeoutMs = 60000 } = {}) {
  if (engineCache) return Promise.resolve(engineCache);
  if (enginePending) return enginePending;
  enginePending = runCheck(timeoutMs)
    .then((r) => { engineCache = r; return r; })
    .finally(() => { enginePending = null; });
  return enginePending;
}

async function runCheck(timeoutMs) {
  {
    const exe = aiExePath();
    if (!exe || !fs.existsSync(exe)) return { ok: false, reason: 'missing', message: 'Mesin AI tidak ada di versi ini.', gpus: [] };
    const tmp = R.makeTempDir('autohd-gpu-');
    try {
      const inDir = path.join(tmp, 'in');
      const outDir = path.join(tmp, 'out');
      fs.mkdirSync(inDir); fs.mkdirSync(outDir);
      await R.runFfmpeg(['-y', '-f', 'lavfi', '-i', 'testsrc2=size=32x32:rate=1', '-frames:v', '1', path.join(inDir, '00000001.png')]);
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), timeoutMs);
      let stderr = '';
      let error = null;
      try {
        const r = await R.runRealEsrgan({ inDir, outDir, model: 'realesr-animevideov3', scale: 2, total: 1, signal: ac.signal });
        stderr = r.stderr;
      } catch (e) {
        error = e;
        stderr = e.detail || '';
      } finally {
        clearTimeout(t);
      }
      const gpus = parseGpus(stderr);
      const chosen = pickGpu(gpus);
      if (error) {
        const timedOut = error.cancelled;
        return {
          ok: false, gpus, chosen,
          reason: timedOut ? 'timeout' : 'failed',
          message: timedOut ? 'Mesin AI tidak merespons di komputer ini.' : 'Mode AI butuh kartu grafis yang mendukung Vulkan dengan driver terbaru.',
        };
      }
      if (!chosen) return { ok: true, gpus, chosen: null, software: false, message: 'GPU tidak dikenali, AI tetap dicoba.' };
      return {
        ok: true, gpus, chosen, software: chosen.kind === 'software',
        message: chosen.kind === 'software'
          ? `Tidak ada GPU yang bisa dipakai AI (hanya ${chosen.name}). AI akan sangat lambat.`
          : `GPU: ${chosen.name}${chosen.kind === 'integrated' ? ' (bawaan prosesor, AI bisa lambat)' : ''}`,
      };
    } finally {
      R.rmrf(tmp);
    }
  }
}

// Kecepatan AI yang sudah terukur (detik per megapiksel hasil), per model, selama aplikasi terbuka.
const speedCache = new Map();

/**
 * Mengukur kecepatan AI pada satu frame asli video. Mengembalikan detik per frame.
 * Bila lebih lama dari timeoutMs, dianggap terlalu lambat (error.tooSlow).
 */
async function benchmark({ frameFile, model, scale, gpu, outMegapixels, timeoutMs, signal }) {
  const tmp = R.makeTempDir('autohd-bench-');
  try {
    const inDir = path.join(tmp, 'in');
    const outDir = path.join(tmp, 'out');
    fs.mkdirSync(inDir); fs.mkdirSync(outDir);
    fs.copyFileSync(frameFile, path.join(inDir, '00000001.png'));
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const t = setTimeout(() => { ac.timedOut = true; ac.abort(); }, timeoutMs);
    const start = Date.now();
    try {
      await R.runRealEsrgan({ inDir, outDir, model, scale, total: 1, gpu, signal: ac.signal });
    } catch (e) {
      if (ac.timedOut) {
        const err = new Error(`AI butuh lebih dari ${Math.round(timeoutMs / 1000)} detik untuk satu frame di komputer ini.`);
        err.tooSlow = true;
        throw err;
      }
      throw e;
    } finally {
      clearTimeout(t);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    // Satu frame juga memuat model dan menyiapkan GPU; sebagian waktu itu hanya sekali per potongan.
    const spf = Math.max(0.01, (Date.now() - start) / 1000);
    if (outMegapixels > 0) speedCache.set(`${model}|${gpu}`, spf / outMegapixels);
    return spf;
  } finally {
    R.rmrf(tmp);
  }
}

function cachedSpeed(model, gpu, outMegapixels) {
  const r = speedCache.get(`${model}|${gpu}`);
  return r ? r * outMegapixels : null;
}

/** Batas wajar lama proses AI untuk satu video: 15 menit, atau 20x durasi untuk video panjang. */
function aiTimeBudget(durationSec) {
  const env = Number(process.env.AUTOHD_AI_MAX_SEC);
  if (env > 0) return env;
  return Math.max(15 * 60, 20 * (durationSec || 0));
}

function resetForTests() { engineCache = null; enginePending = null; speedCache.clear(); }

module.exports = { classifyGpu, parseGpus, pickGpu, checkEngine, benchmark, cachedSpeed, aiTimeBudget, resetForTests };
