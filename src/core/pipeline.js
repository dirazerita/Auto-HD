'use strict';
// Menyusun rantai filter dan argumen ffmpeg. Semua fungsi di sini murni (tanpa efek samping)
// supaya mudah diuji.
const { FORMATS, QUALITY, MAXRATE } = require('./presets');

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** Ukuran keluaran (lebar x tinggi) sesuai format dan resolusi yang dipilih. */
function targetSize(info, opts) {
  const res = opts.resolution;
  const ratio = FORMATS[opts.format] && FORMATS[opts.format].ratio;
  if (ratio) {
    const [rw, rh] = ratio;
    if (rw <= rh) return { W: even(res), H: even((res * rh) / rw) };
    return { W: even((res * rw) / rh), H: even(res) };
  }
  // "keep": sisi pendek = resolusi, sisi panjang ikut rasio asli.
  const w = info.width || 1080;
  const h = info.height || 1920;
  if (w <= h) return { W: even(res), H: even((res * h) / w) };
  return { W: even((res * w) / h), H: even(res) };
}

/** Filter yang diterapkan pada resolusi asli (lebih cepat dan lebih bersih sebelum diperbesar). */
function preFilters(info, opts, avail, { forPreview = false, forceFps = null } = {}) {
  const f = [];
  if (info.sar && Math.abs(info.sar - 1) > 0.01 && !info.rotation) f.push('scale=iw*sar:ih,setsar=1');
  if (info.interlaced && has(avail, 'bwdif')) f.push('bwdif=mode=send_frame');
  if (opts.stabilize && has(avail, 'deshake')) f.push('deshake');
  if (opts.deblock && has(avail, 'deblock')) f.push('deblock=filter=weak:block=8');
  switch (opts.denoise) {
    case 'light': f.push('hqdn3d=2:1.5:3:3'); break;
    case 'medium': f.push('hqdn3d=4:3:6:4.5'); break;
    case 'strong':
      f.push(has(avail, 'nlmeans') ? 'nlmeans=s=3.5:p=7:r=9' : 'hqdn3d=6:4.5:9:6.75');
      break;
    default: break;
  }
  // Anti belang di resolusi asli: hasilnya sama, biayanya ~9x lebih murah daripada di 1080p.
  if (opts.deband) {
    if (has(avail, 'deband')) f.push('deband=1thr=0.015:2thr=0.015:3thr=0.015:4thr=0.015:range=16:blur=1');
    else if (has(avail, 'gradfun')) f.push('gradfun=1.2:16');
  }
  if (!forPreview) {
    const fpsF = fpsFilter(info, opts, avail, forceFps);
    if (fpsF) f.push(fpsF);
  }
  return f;
}

/** Frame rate keluaran. TikTok menerima maksimal 60 fps. */
function outputFps(info, opts) {
  if (opts.fps === '30') return 30;
  if (opts.fps === '60' || opts.fps === '60smooth') return 60;
  const src = info.fps || 30;
  return src > 60 ? 60 : src;
}

function fpsFilter(info, opts, avail, forceFps) {
  if (opts.fps === '60smooth' && has(avail, 'minterpolate') && (info.fps || 30) < 59) {
    return 'minterpolate=fps=60:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1';
  }
  const target = outputFps(info, opts);
  if (forceFps || opts.fps !== 'keep' || (info.fps || 0) > 60) return `fps=${fmtRate(forceFps || target)}`;
  return null;
}

function fmtRate(r) {
  // 29.97 dan kawan-kawan ditulis sebagai pecahan agar tepat.
  const known = { 23.976: '24000/1001', 29.97: '30000/1001', 59.94: '60000/1001' };
  const rounded = Math.round(r * 1000) / 1000;
  return known[rounded] || String(rounded);
}

/** Filter setelah diperbesar: warna, ketajaman, lalu format standar. */
function postFilters(opts, avail) {
  const f = [];
  if (opts.color === 'natural') f.push('eq=contrast=1.04:saturation=1.08');
  if (opts.color === 'vivid') {
    f.push('eq=contrast=1.08:saturation=1.18:gamma=0.98');
    if (has(avail, 'vibrance')) f.push('vibrance=intensity=0.15');
  }
  const casStrength = { light: 0.35, medium: 0.55, strong: 0.75 }[opts.sharpen];
  const unsharpAmount = { light: 0.5, medium: 0.8, strong: 1.1 }[opts.sharpen];
  if (casStrength) {
    if (has(avail, 'cas')) {
      f.push(`cas=strength=${casStrength}`);
      if (opts.sharpen === 'strong') f.push('unsharp=5:5:0.4:3:3:0');
    } else {
      f.push(`unsharp=5:5:${unsharpAmount}:3:3:0`);
    }
  }
  f.push('format=yuv420p', 'setsar=1');
  return f;
}

const SCALE_FLAGS = 'flags=lanczos+accurate_rnd+full_chroma_int';
const COLOR_OUT = 'out_color_matrix=bt709:out_range=tv';

/**
 * Menyusun filter_complex lengkap. inLabel = label input video (mis. "0:v"), keluaran [vout].
 * srcW/srcH = ukuran gambar yang masuk ke tahap perbesaran (untuk mode AI: ukuran hasil AI).
 */
function buildGraph({ inLabel = '0:v', pre = [], post = [], W, H, fit, fixedRatio, srcW, srcH }) {
  const preStr = pre.length ? pre.join(',') + ',' : '';
  const postStr = post.join(',');
  const srcAspect = srcW && srcH ? srcW / srcH : 0;
  const sameAspect = srcAspect && Math.abs(srcAspect - W / H) < 0.01;

  if (!fixedRatio || sameAspect) {
    return `[${inLabel}]${preStr}scale=${W}:${H}:${SCALE_FLAGS}:${COLOR_OUT},${postStr}[vout]`;
  }
  if (fit === 'crop') {
    return `[${inLabel}]${preStr}scale=${W}:${H}:force_original_aspect_ratio=increase:${SCALE_FLAGS}:${COLOR_OUT},crop=${W}:${H},${postStr}[vout]`;
  }
  if (fit === 'pad') {
    return `[${inLabel}]${preStr}scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2:${SCALE_FLAGS}:${COLOR_OUT},pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black,${postStr}[vout]`;
  }
  // blur: video di tengah, latar belakang versi buram dari video yang sama.
  const bw = even(W / 12);
  const bh = even(H / 12);
  return [
    `[${inLabel}]${preStr}split=2[bgsrc][fgsrc]`,
    `[bgsrc]scale=${bw}:${bh}:force_original_aspect_ratio=increase:force_divisible_by=2,crop=${bw}:${bh},boxblur=6:2,scale=${W}:${H}:flags=bicubic:${COLOR_OUT},eq=brightness=-0.06:saturation=0.9[bg]`,
    `[fgsrc]scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2:${SCALE_FLAGS}:${COLOR_OUT}[fg]`,
    `[bg][fg]overlay=(W-w)/2:(H-h)/2,${postStr}[vout]`,
  ].join(';');
}

function videoEncodeArgs(opts, fps, H, W) {
  const q = QUALITY[opts.quality];
  const shortSide = Math.min(W, H);
  const maxKey = shortSide >= 2160 ? 2160 : shortSide >= 1440 ? 1440 : 1080;
  const maxrate = MAXRATE[maxKey];
  const level = maxKey === 2160 ? '5.2' : maxKey === 1440 ? '5.1' : '4.2';
  const gop = Math.max(1, Math.round((fps || 30) * 2));
  return [
    '-c:v', 'libx264', '-preset', q.preset, '-crf', String(q.crf),
    '-maxrate', `${maxrate}M`, '-bufsize', `${maxrate * 2}M`,
    '-profile:v', 'high', '-level:v', level, '-pix_fmt', 'yuv420p',
    '-g', String(gop), '-bf', '2',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
  ];
}

function audioEncodeArgs(opts) {
  const a = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'];
  if (opts.audio === 'normalize') a.push('-af', 'loudnorm=I=-14:TP=-1.5:LRA=11');
  return a;
}

const os = require('os');
const THREADS = String(Math.max(1, os.cpus().length || 1));

const commonOut = ['-movflags', '+faststart', '-map_metadata', '-1', '-metadata', 'encoder=Auto HD'];

/** Argumen ffmpeg untuk mode cepat (semua dalam satu proses ffmpeg). */
function fastArgs({ input, output, info, opts, avail }) {
  const { W, H } = targetSize(info, opts);
  const fixedRatio = !!FORMATS[opts.format].ratio;
  const graph = buildGraph({
    pre: preFilters(info, opts, avail), post: postFilters(opts, avail),
    W, H, fit: opts.fit, fixedRatio, srcW: info.width, srcH: info.height,
  });
  const fps = outputFps(info, opts);
  const args = ['-hide_banner', '-y', '-i', input, '-filter_complex_threads', THREADS, '-filter_complex', graph, '-map', '[vout]'];
  if (info.hasAudio) args.push('-map', '0:a:0', ...audioEncodeArgs(opts));
  else args.push('-an');
  args.push(...videoEncodeArgs(opts, fps, H, W), ...commonOut, output);
  return { args, W, H, fps };
}

/** Mode AI tahap 1: bersihkan di resolusi asli lalu pecah menjadi gambar per frame. */
function aiExtractArgs({ input, framesDir, info, opts, avail }) {
  const fps = outputFps(info, opts);
  const pre = preFilters(info, opts, avail, { forceFps: opts.fps === '60smooth' ? null : fps });
  if (opts.fps === '60smooth' && !pre.some((p) => p.startsWith('minterpolate') || p.startsWith('fps='))) pre.push('fps=60');
  pre.push('format=rgb24');
  const args = ['-hide_banner', '-y', '-i', input, '-vf', pre.join(','), '-fps_mode', 'cfr', '-an',
    '-start_number', '1', `${framesDir}/%08d.png`];
  return { args, fps };
}

/** Mode AI tahap 3: susun satu potongan frame hasil AI menjadi segmen video (tanpa audio). */
function aiSegmentArgs({ upDir, output, info, opts, avail, fps, upW, upH }) {
  const { W, H } = targetSize(info, opts);
  const fixedRatio = !!FORMATS[opts.format].ratio;
  const graph = buildGraph({
    inLabel: '0:v', pre: [], post: postFilters(opts, avail),
    W, H, fit: opts.fit, fixedRatio, srcW: upW, srcH: upH,
  });
  const args = ['-hide_banner', '-y', '-framerate', fmtRate(fps), '-start_number', '1', '-i', `${upDir}/%08d.png`,
    '-filter_complex_threads', THREADS, '-filter_complex', graph, '-map', '[vout]', '-an',
    ...videoEncodeArgs(opts, fps, H, W), '-video_track_timescale', '90000', output];
  return { args, W, H };
}

/** Mode AI tahap 4: gabungkan semua segmen (tanpa encode ulang) dan tambahkan audio asli. */
function aiConcatArgs({ listFile, input, output, info, opts }) {
  const args = ['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', listFile];
  if (info.hasAudio) args.push('-i', input);
  args.push('-map', '0:v', '-c:v', 'copy');
  if (info.hasAudio) args.push('-map', '1:a:0', ...audioEncodeArgs(opts), '-shortest');
  else args.push('-an');
  args.push(...commonOut, output);
  return { args };
}

/** Skala AI yang dipakai: model cepat bisa 2x/3x/4x, model terbaik selalu 4x. */
function aiScale(info, opts) {
  if (opts.upscaler === 'ai-best') return 4;
  return aiScaleFor(neededScale(info, opts));
}

/**
 * Seberapa besar gambar asli perlu diperbesar. Untuk latar blur / garis hitam, video utama
 * hanya mengisi sisi yang pas, jadi tidak perlu diperbesar sampai menutup seluruh bingkai.
 */
function neededScale(info, opts) {
  const { W, H } = targetSize(info, opts);
  const sx = W / (info.width || 1);
  const sy = H / (info.height || 1);
  const fixedRatio = !!FORMATS[opts.format].ratio;
  if (fixedRatio && opts.fit !== 'crop') return Math.min(sx, sy);
  return Math.max(sx, sy);
}

function aiScaleFor(need) {
  if (need <= 2) return 2;
  if (need <= 3) return 3;
  return 4;
}

function aiModel(opts) {
  return opts.upscaler === 'ai-best' ? 'realesrgan-x4plus' : 'realesr-animevideov3';
}

function has(avail, name) {
  return !avail || avail.has(name);
}

module.exports = {
  targetSize, preFilters, postFilters, buildGraph, outputFps, fmtRate,
  fastArgs, aiExtractArgs, aiSegmentArgs, aiConcatArgs, aiScale, aiModel, neededScale, videoEncodeArgs,
};
