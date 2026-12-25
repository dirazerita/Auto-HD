'use strict';
const fs = require('fs');
const path = require('path');
const { probe } = require('./probe');
const { normalizeOptions, FORMATS } = require('./presets');
const P = require('./pipeline');
const R = require('./runner');
const AI = require('./ai');

const AI_CHUNK = Number(process.env.AUTOHD_AI_CHUNK) || 120; // frame per potongan AI
const VIDEO_EXT = ['.mp4', '.mov', '.m4v', '.mkv', '.avi', '.webm', '.3gp', '.wmv', '.flv', '.mpg', '.mpeg', '.ts', '.mts', '.m2ts'];

function isVideoFile(p) {
  return VIDEO_EXT.includes(path.extname(p).toLowerCase());
}

/** Nama file hasil yang tidak menimpa file lain. */
function outputPathFor(input, opts) {
  const o = normalizeOptions(opts);
  const dir = o.outputDir || path.join(path.dirname(input), 'Auto-HD');
  const base = path.basename(input, path.extname(input));
  const label = o.resolution === 2160 ? '4K' : o.resolution === 1440 ? '2K' : '1080p';
  let out = path.join(dir, `${base}${o.suffix}_${label}.mp4`);
  let n = 2;
  while (fs.existsSync(out)) out = path.join(dir, `${base}${o.suffix}_${label} (${n++}).mp4`);
  return out;
}

/**
 * Memproses satu video. onProgress({ stage, percent, text, eta, notice }) — percent 0..100,
 * eta = perkiraan sisa detik (bila sudah bisa dihitung).
 * Mengembalikan info file hasil, mesin yang benar-benar dipakai, dan hasil cek kelayakan TikTok.
 */
async function processVideo(input, rawOpts, { output, onProgress = () => {}, signal } = {}) {
  const opts = normalizeOptions(rawOpts);
  const info = await probe(input);
  const avail = await R.availableFilters();
  output = output || outputPathFor(input, opts);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output.replace(/\.mp4$/i, '') + '.part.mp4';
  const started = Date.now();
  const ctx = { input, part, info, opts, avail, onProgress, signal };
  let engineUsed = opts.upscaler;
  let fallbackReason = null;
  let gpu = null;
  try {
    if (opts.upscaler === 'fast') {
      await runFast(ctx);
    } else {
      try {
        gpu = await runAi(ctx);
      } catch (e) {
        if (e.cancelled || !e.canFallback || !opts.aiAutoFallback) throw e;
        fallbackReason = e.message;
        engineUsed = 'fast';
        if (e.rememberSlow) slowVerdict.set(P.aiModel(opts), e.message);
        onProgress({ stage: 'fallback', percent: 0, text: 'AI terlalu lambat, pindah ke mode Cepat...', notice: e.message });
        R.rmrf(part);
        await runFast(ctx);
      }
    }
    if (fs.existsSync(output)) fs.rmSync(output, { force: true });
    fs.renameSync(part, output);
    const outInfo = await probe(output);
    const check = tiktokCheck(outInfo);
    onProgress({ stage: 'done', percent: 100, text: 'Selesai', eta: 0 });
    return { input, output, info, outInfo, check, engineUsed, fallbackReason, gpu, seconds: (Date.now() - started) / 1000 };
  } catch (e) {
    R.rmrf(part);
    throw e;
  }
}

// Model AI yang sudah terbukti terlalu lambat/macet di komputer ini selama aplikasi terbuka.
const slowVerdict = new Map();

/** Mode Cepat: satu proses ffmpeg. Sisa waktu dihitung dari kecepatan ffmpeg yang sebenarnya. */
async function runFast({ input, part, info, opts, avail, onProgress, signal }) {
  const { args } = P.fastArgs({ input, output: part, info, opts: Object.assign({}, opts, { upscaler: 'fast' }), avail });
  const t0 = Date.now();
  onProgress({ stage: 'encode', percent: 0, text: 'Memproses...' });
  await R.runFfmpeg(args, {
    signal,
    onTime: (t) => {
      const el = (Date.now() - t0) / 1000;
      const eta = t > 0.5 && el > 2 ? Math.max(0, ((info.duration - t) * el) / t) : null;
      onProgress({ stage: 'encode', percent: pct(t, info.duration), text: 'Memproses...', eta });
    },
  });
}

function fallbackError(message, { rememberSlow = true } = {}) {
  const e = new Error(message);
  e.canFallback = true;
  e.rememberSlow = rememberSlow;
  return e;
}

function fmtDuration(sec) {
  if (sec < 90) return `${Math.max(1, Math.round(sec))} detik`;
  if (sec < 5400) return `${Math.round(sec / 60)} menit`;
  return `${(sec / 3600).toFixed(1).replace('.', ',')} jam`;
}

/**
 * Mode AI: cek GPU, pecah frame, ukur kecepatan pada satu frame, lalu proses per potongan.
 * Bila AI tidak bisa jalan, terlalu lambat, atau macet, melempar error yang boleh dialihkan
 * ke mode Cepat. Mengembalikan nama GPU yang dipakai.
 */
async function runAi({ input, part, info, opts, avail, onProgress, signal }) {
  const model = P.aiModel(opts);
  const auto = opts.aiAutoFallback;
  if (auto && slowVerdict.has(model)) throw fallbackError(`${slowVerdict.get(model)} (sudah dicek di video sebelumnya)`, { rememberSlow: false });

  onProgress({ stage: 'check', percent: 0, text: 'Mengecek GPU untuk AI...' });
  const eng = await AI.checkEngine();
  if (signal && signal.aborted) throw new R.Cancelled();
  if (!eng.ok) throw fallbackError(eng.message);
  if (eng.software && auto) throw fallbackError(eng.message);
  const gpuIndex = eng.chosen ? eng.chosen.index : null;
  const gpuName = eng.chosen ? eng.chosen.name : null;

  const tmp = R.makeTempDir();
  try {
    const framesDir = path.join(tmp, 'in');
    fs.mkdirSync(framesDir);
    // Tahap 1 (0-3%): pecah video menjadi gambar (cepat, resolusi asli).
    const ex = P.aiExtractArgs({ input, framesDir, info, opts, avail });
    onProgress({ stage: 'extract', percent: 0, text: 'Menyiapkan frame...' });
    await R.runFfmpeg(ex.args, {
      signal,
      onTime: (t) => onProgress({ stage: 'extract', percent: pct(t, info.duration) * 0.03, text: 'Menyiapkan frame...' }),
    });
    const frames = fs.readdirSync(framesDir).filter((n) => n.endsWith('.png')).sort();
    const total = frames.length;
    if (!total) throw new Error('Tidak ada frame yang bisa diambil dari video.');

    const scale = P.aiScale(info, opts);
    const upW = (info.width || 0) * scale;
    const upH = (info.height || 0) * scale;
    const outMP = (upW * upH) / 1e6;
    const budget = AI.aiTimeBudget(info.duration);

    // Tahap 2: ukur kecepatan AI di komputer ini pada satu frame asli.
    let spf = AI.cachedSpeed(model, gpuIndex, outMP);
    if (!spf) {
      onProgress({ stage: 'bench', percent: 3, text: `Mengukur kecepatan AI${gpuName ? ` (${gpuName})` : ''}...` });
      const benchTimeout = auto ? Math.min(120000, Math.max(20000, (budget / total) * 4 * 1000)) : 10 * 60 * 1000;
      try {
        spf = await AI.benchmark({ frameFile: path.join(framesDir, frames[0]), model, scale, gpu: gpuIndex, outMegapixels: outMP, timeoutMs: benchTimeout, signal });
      } catch (e) {
        if (e.cancelled) throw e;
        throw fallbackError(e.tooSlow ? e.message : (e.message || 'Mesin AI gagal berjalan.'));
      }
    }
    const estAi = spf * total * 0.85;
    if (auto && estAi > budget) {
      throw fallbackError(`AI butuh sekitar ${fmtDuration(estAi)} untuk video ini di komputer ini`);
    }

    // Tahap 3 (3-100%): AI per potongan, langsung dijadikan segmen video supaya disk tidak penuh.
    const W_AI = 0.85;
    const W_ENC = 0.12;
    const aiStart = Date.now();
    let aiDone = 0;
    let encDone = 0;
    let encSpf = 0.05;
    const segs = [];
    const report = (text) => {
      const elapsedAi = (Date.now() - aiStart) / 1000;
      const obsSpf = aiDone >= 2 ? elapsedAi / aiDone : spf;
      const eta = (total - aiDone) * obsSpf + (total - encDone) * encSpf;
      onProgress({ stage: 'ai', percent: 3 + ((aiDone * W_AI + encDone * W_ENC) / total) * 100, text, eta });
      return { elapsedAi, eta };
    };
    for (let start = 0; start < total; start += AI_CHUNK) {
      const chunk = frames.slice(start, start + AI_CHUNK);
      const k = segs.length;
      const inK = path.join(tmp, `in_${k}`);
      const outK = path.join(tmp, `out_${k}`);
      fs.mkdirSync(inK);
      fs.mkdirSync(outK);
      chunk.forEach((n, i) => fs.renameSync(path.join(framesDir, n), path.join(inK, `${String(i + 1).padStart(8, '0')}.png`)));
      const base = aiDone;
      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try {
        await R.runRealEsrgan({
          inDir: inK, outDir: outK, model, scale, total: chunk.length, gpu: gpuIndex, signal: ctl.signal,
          stallMs: Number(process.env.AUTOHD_AI_STALL_MS) || Math.max(auto ? 60000 : 300000, spf * (auto ? 12 : 30) * 1000),
          onCount: (n) => {
            aiDone = base + Math.min(n, chunk.length);
            const { elapsedAi, eta } = report(`AI memperjelas frame ${aiDone}/${total}`);
            // Ternyata jauh lebih lambat dari hasil ukur: jangan biarkan pengguna menunggu berjam-jam.
            if (auto && aiDone > base + 2 && elapsedAi + eta > budget * 1.5) { ctl.slow = true; ctl.abort(); }
          },
        });
      } catch (e) {
        if (ctl.slow) throw fallbackError(`AI ternyata butuh sekitar ${fmtDuration((Date.now() - aiStart) / 1000 + (total - aiDone) * ((Date.now() - aiStart) / 1000 / Math.max(1, aiDone)))} untuk video ini`);
        if (e.cancelled) throw e;
        if (e.stalled || e.noGpu) throw fallbackError(e.message);
        throw fallbackError(e.message, { rememberSlow: false });
      } finally {
        if (signal) signal.removeEventListener('abort', onAbort);
      }
      R.rmrf(inK);
      const seg = path.join(tmp, `seg_${String(k).padStart(4, '0')}.mp4`);
      const sa = P.aiSegmentArgs({ upDir: outK, output: seg, info, opts, avail, fps: ex.fps, upW, upH });
      const e0 = Date.now();
      await R.runFfmpeg(sa.args, { signal });
      encSpf = (Date.now() - e0) / 1000 / chunk.length;
      R.rmrf(outK);
      segs.push(seg);
      encDone += chunk.length;
      report(`Menyusun video HD ${encDone}/${total}`);
    }
    R.rmrf(framesDir);
    // Tahap 4: gabungkan segmen + audio asli (tanpa encode ulang video).
    const listFile = path.join(tmp, 'segments.txt');
    fs.writeFileSync(listFile, segs.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
    const ca = P.aiConcatArgs({ listFile, input, output: part, info, opts });
    onProgress({ stage: 'encode', percent: 99, text: 'Menambahkan suara...', eta: 2 });
    await R.runFfmpeg(ca.args, { signal });
    return gpuName;
  } finally {
    R.rmrf(tmp);
  }
}

function pct(t, d) {
  if (!d) return 0;
  return Math.max(0, Math.min(100, (t / d) * 100));
}

/** Cek hasil terhadap rekomendasi upload TikTok. */
function tiktokCheck(o) {
  const items = [];
  const short = Math.min(o.width, o.height);
  items.push({ ok: short >= 1080, text: `Resolusi ${o.width}x${o.height}${short >= 1080 ? ' (HD)' : ' (belum HD)'}` });
  items.push({ ok: o.codec === 'h264', text: `Codec ${String(o.codec).toUpperCase()}` });
  items.push({ ok: o.fps <= 60.01, text: `${Math.round(o.fps * 100) / 100} fps` });
  const mb = o.sizeBytes / 1024 / 1024;
  items.push({ ok: mb <= 287, text: `${mb.toFixed(1)} MB${mb > 287 ? ' (besar, upload lewat komputer)' : ''}` });
  const ratio = o.width / o.height;
  items.push({ ok: Math.abs(ratio - 9 / 16) < 0.02, text: Math.abs(ratio - 9 / 16) < 0.02 ? 'Rasio 9:16' : 'Rasio bukan 9:16', soft: true });
  items.push({ ok: o.duration >= 3, text: `Durasi ${o.duration.toFixed(1)} detik${o.duration < 3 ? ' (TikTok minimal 3 detik)' : ''}`, soft: true });
  return { ok: items.filter((i) => !i.soft).every((i) => i.ok), items };
}

/** Thumbnail kecil (JPEG data URL) untuk daftar antrean. */
async function thumbnail(input, info) {
  const t = info && info.duration ? Math.min(info.duration * 0.3, 5) : 0;
  const buf = await R.grabFrame(['-ss', String(t), '-i', input, '-frames:v', '1', '-vf', 'scale=240:240:force_original_aspect_ratio=decrease', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '5', 'pipe:1']);
  return `data:image/jpeg;base64,${buf.toString('base64')}`;
}

/**
 * Pratinjau sebelum/sesudah pada satu frame. Mengembalikan dua data URL PNG.
 * "Sebelum" = frame asli diperbesar biasa (bicubic) ke ukuran yang sama, supaya adil dibandingkan.
 */
async function preview(input, rawOpts, atSeconds, { signal } = {}) {
  const opts = normalizeOptions(rawOpts);
  const info = await probe(input);
  const avail = await R.availableFilters();
  const t = Math.max(0, Math.min(atSeconds == null ? info.duration * 0.4 : atSeconds, Math.max(0, info.duration - 0.1)));
  const { W, H } = P.targetSize(info, opts);
  const fixedRatio = !!FORMATS[opts.format].ratio;
  const plain = P.buildGraph({ pre: [], post: ['format=rgb24'], W, H, fit: opts.fit, fixedRatio, srcW: info.width, srcH: info.height })
    .replace(/flags=lanczos\+accurate_rnd\+full_chroma_int/g, 'flags=bicubic');
  const before = await R.grabFrame(['-ss', String(t), '-i', input, '-filter_complex', plain, '-map', '[vout]', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1']);
  let after;
  if (opts.upscaler === 'fast') {
    const graph = P.buildGraph({ pre: P.preFilters(info, opts, avail, { forPreview: true }), post: [...P.postFilters(opts, avail), 'format=rgb24'], W, H, fit: opts.fit, fixedRatio, srcW: info.width, srcH: info.height });
    after = await R.grabFrame(['-ss', String(t), '-i', input, '-filter_complex', graph, '-map', '[vout]', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1']);
  } else {
    const tmp = R.makeTempDir('autohd-prev-');
    try {
      const inDir = path.join(tmp, 'in');
      const outDir = path.join(tmp, 'out');
      fs.mkdirSync(inDir); fs.mkdirSync(outDir);
      const pre = [...P.preFilters(info, opts, avail, { forPreview: true }), 'format=rgb24'];
      await R.runFfmpeg(['-y', '-ss', String(t), '-i', input, '-vf', pre.join(','), '-frames:v', '1', path.join(inDir, '00000001.png')], { signal });
      const scale = P.aiScale(info, opts);
      const eng = await AI.checkEngine();
      if (!eng.ok) throw new Error(`${eng.message} Pratinjau AI tidak bisa dibuat, pakai mode Cepat.`);
      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => { ctl.timedOut = true; ctl.abort(); }, 120000);
      try {
        await R.runRealEsrgan({ inDir, outDir, model: P.aiModel(opts), scale, total: 1, signal: ctl.signal, gpu: eng.chosen ? eng.chosen.index : null });
      } catch (e) {
        if (ctl.timedOut) throw new Error('AI terlalu lambat di komputer ini (lebih dari 2 menit untuk satu frame). Pakai mode Cepat.');
        throw e;
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      }
      const graph = P.buildGraph({ pre: [], post: [...P.postFilters(opts, avail), 'format=rgb24'], W, H, fit: opts.fit, fixedRatio, srcW: info.width * scale, srcH: info.height * scale });
      after = await R.grabFrame(['-i', path.join(outDir, '00000001.png'), '-filter_complex', graph, '-map', '[vout]', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1']);
    } finally {
      R.rmrf(tmp);
    }
  }
  return {
    width: W, height: H, at: t,
    before: `data:image/png;base64,${before.toString('base64')}`,
    after: `data:image/png;base64,${after.toString('base64')}`,
  };
}

function resetAiState() { slowVerdict.clear(); AI.resetForTests(); }

module.exports = { resetAiState, processVideo, outputPathFor, tiktokCheck, thumbnail, preview, isVideoFile, VIDEO_EXT, probe };
