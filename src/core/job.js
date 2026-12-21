'use strict';
const fs = require('fs');
const path = require('path');
const { probe } = require('./probe');
const { normalizeOptions, FORMATS } = require('./presets');
const P = require('./pipeline');
const R = require('./runner');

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
 * Memproses satu video. onProgress({ stage, percent, text }) — percent 0..100.
 * Mengembalikan info file hasil serta hasil cek kelayakan TikTok.
 */
async function processVideo(input, rawOpts, { output, onProgress = () => {}, signal } = {}) {
  const opts = normalizeOptions(rawOpts);
  const info = await probe(input);
  const avail = await R.availableFilters();
  output = output || outputPathFor(input, opts);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output.replace(/\.mp4$/i, '') + '.part.mp4';
  const started = Date.now();
  let tmp = null;
  try {
    if (opts.upscaler === 'fast') {
      const { args } = P.fastArgs({ input, output: part, info, opts, avail });
      onProgress({ stage: 'encode', percent: 0, text: 'Memproses...' });
      await R.runFfmpeg(args, {
        signal,
        onTime: (t) => onProgress({ stage: 'encode', percent: pct(t, info.duration), text: 'Memproses...' }),
      });
    } else {
      tmp = R.makeTempDir();
      const framesDir = path.join(tmp, 'in');
      fs.mkdirSync(framesDir);
      // Tahap 1 (0-10%): pecah video menjadi gambar.
      const ex = P.aiExtractArgs({ input, framesDir, info, opts, avail });
      onProgress({ stage: 'extract', percent: 0, text: 'Menyiapkan frame...' });
      await R.runFfmpeg(ex.args, {
        signal,
        onTime: (t) => onProgress({ stage: 'extract', percent: pct(t, info.duration) * 0.1, text: 'Menyiapkan frame...' }),
      });
      const frames = fs.readdirSync(framesDir).filter((n) => n.endsWith('.png')).sort();
      const total = frames.length;
      if (!total) throw new Error('Tidak ada frame yang bisa diambil dari video.');
      // Tahap 2+3 (10-95%): AI per potongan lalu langsung dijadikan segmen video,
      // supaya frame besar hasil AI tidak memenuhi disk.
      const scale = P.aiScale(info, opts);
      const upW = (info.width || 0) * scale;
      const upH = (info.height || 0) * scale;
      const segs = [];
      let doneFrames = 0;
      for (let start = 0; start < total; start += AI_CHUNK) {
        const chunk = frames.slice(start, start + AI_CHUNK);
        const k = segs.length;
        const inK = path.join(tmp, `in_${k}`);
        const outK = path.join(tmp, `out_${k}`);
        fs.mkdirSync(inK);
        fs.mkdirSync(outK);
        chunk.forEach((n, i) => fs.renameSync(path.join(framesDir, n), path.join(inK, `${String(i + 1).padStart(8, '0')}.png`)));
        const base = doneFrames;
        await R.runRealEsrgan({
          inDir: inK, outDir: outK, model: P.aiModel(opts), scale, total: chunk.length, signal,
          onCount: (n) => {
            const c = Math.min(n, chunk.length);
            onProgress({ stage: 'ai', percent: 10 + ((base + c * 0.85) / total) * 85, text: `AI memperjelas frame ${base + c}/${total}` });
          },
        });
        R.rmrf(inK);
        const seg = path.join(tmp, `seg_${String(k).padStart(4, '0')}.mp4`);
        const sa = P.aiSegmentArgs({ upDir: outK, output: seg, info, opts, avail, fps: ex.fps, upW, upH });
        await R.runFfmpeg(sa.args, { signal });
        R.rmrf(outK);
        segs.push(seg);
        doneFrames += chunk.length;
        onProgress({ stage: 'encode', percent: 10 + (doneFrames / total) * 85, text: `Menyusun video HD ${doneFrames}/${total}` });
      }
      R.rmrf(framesDir);
      // Tahap 4 (95-100%): gabungkan segmen + audio asli.
      const listFile = path.join(tmp, 'segments.txt');
      fs.writeFileSync(listFile, segs.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
      const ca = P.aiConcatArgs({ listFile, input, output: part, info, opts });
      await R.runFfmpeg(ca.args, {
        signal,
        onTime: (t) => onProgress({ stage: 'encode', percent: 95 + pct(t, info.duration) * 0.05, text: 'Menambahkan suara...' }),
      });
    }
    if (fs.existsSync(output)) fs.rmSync(output, { force: true });
    fs.renameSync(part, output);
    const outInfo = await probe(output);
    const check = tiktokCheck(outInfo);
    onProgress({ stage: 'done', percent: 100, text: 'Selesai' });
    return { input, output, info, outInfo, check, seconds: (Date.now() - started) / 1000 };
  } catch (e) {
    R.rmrf(part);
    throw e;
  } finally {
    if (tmp) R.rmrf(tmp);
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
      await R.runRealEsrgan({ inDir, outDir, model: P.aiModel(opts), scale, total: 1, signal });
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

module.exports = { processVideo, outputPathFor, tiktokCheck, thumbnail, preview, isVideoFile, VIDEO_EXT, probe };
